import { NOOP, extend } from '@vue/shared'
import type { ComputedRefImpl } from './computed'
import {
  DirtyLevels,
  type TrackOpTypes,
  type TriggerOpTypes,
} from './constants'
import type { Dep } from './dep'
import { type EffectScope, recordEffectScope } from './effectScope'

export type EffectScheduler = (...args: any[]) => any

export type DebuggerEvent = {
  effect: ReactiveEffect
} & DebuggerEventExtraInfo

export type DebuggerEventExtraInfo = {
  target: object
  type: TrackOpTypes | TriggerOpTypes
  key: any
  newValue?: any
  oldValue?: any
  oldTarget?: Map<any, any> | Set<any>
}

export let activeEffect: ReactiveEffect | undefined

export class ReactiveEffect<T = any> {
  active = true
  // 当前的effect和哪些dep相关联 
  // 在一次 effect 函数（或组件渲染函数、计算属性 getter）的执行过程中，读取了多个不同的响应式属性。
  // 1. 清除废弃依赖（分支切换问题）
  // 2. 主动停止监听：当你调用 effect.stop() 停止这个响应式副作用，或者 Vue 组件卸载时，
  //    系统需要遍历这个 effect 的 deps 数组，顺藤摸瓜找到所有的 dep（比如找到 firstName 的 dep），
  //    然后把这个 effect 从它们的列表里删掉，防止内存泄漏
  // 3. 解决计算属性缓存依赖（Dirty Checking）：防止重复计算
  deps: Dep[] = []

  /**
   * Can be attached after creation
   * @internal
   */
  computed?: ComputedRefImpl<T>
  /**
   * @internal
   */
  allowRecurse?: boolean

  onStop?: () => void
  // dev only
  onTrack?: (event: DebuggerEvent) => void
  // dev only
  onTrigger?: (event: DebuggerEvent) => void

  /**
   * @internal
   */
  _dirtyLevel = DirtyLevels.Dirty // 计算属性的是否是脏值, 默认是脏值
  /**
   * @internal
   */
  // 记录当前的effect执行了几次, 执行一次会++
  // 在同一次effect执行中, 比如message被使用了多次, 那么其实只收集一次/执行一次即可
  // <h1>{{message}}-{{message}}-{{message}}<h1>
  _trackId = 0
  /**
   * @internal
   */
  _runnings = 0 // 记录是否正在运行
  /**
   * @internal
   */
  _shouldSchedule = false // 可以控制是否需要调度
  /**
   * @internal
   */
  _depsLength = 0 // 记录关联的dep的下标, 默认是0

  constructor(
    public fn: () => T, // 传入一个依赖的函数
    public trigger: () => void,
    public scheduler?: EffectScheduler,
    scope?: EffectScope,
  ) {
    // 将当前的 effect 实例收集到 scope(如果有的话) 中, 方便后续的清理工作
    recordEffectScope(this, scope)
  }

  // 用于判断当前 effect（通常是 computed 内部的 effect）的值是否是“脏的”（即是否需要重新执行函数求新值）
  public get dirty() {
    // 如果当前状态是“可能脏”（MaybeDirty）
    // 这通常发生在它依赖了另一个 computed 属性，而那个上游的 computed 的依赖项变了，触发了派发更新，
    // 但我们还不确定那个上游 computed 的【最终计算结果】是否真的变了。
    if (
      this._dirtyLevel === DirtyLevels.MaybeDirty_ComputedSideEffect ||
      this._dirtyLevel === DirtyLevels.MaybeDirty
    ) {
      // 状态切换为“正在查询是否脏”，防止循环依赖导致死循环
      this._dirtyLevel = DirtyLevels.QueryingDirty
      // 暂停依赖收集：在验证上游 computed 是否真正改变的过程中，当前运行环境不应该再去意外收集新的依赖
      pauseTracking()
      // 遍历当前 effect 依赖的所有 dep 集合
      for (let i = 0; i < this._depsLength; i++) {
        const dep = this.deps[i]
        // 如果当前依赖项/上游依赖本身也是一个 computed 属性
        if (dep.computed) {
          // 触发上游 computed 进行求值运算（本质上是调用了 computed.value 去触发它的 getter）
          triggerComputed(dep.computed)
          // 如果上游 computed 重新求值后，发现它的返回值确实变了！
          // 它内部的 trigger 机制就会把当前这个 effect 的状态直接提升为 Dirty
          if (this._dirtyLevel >= DirtyLevels.Dirty) {
            // 只要确认自己已经是“脏”的了，就没必要再查后面的依赖了，直接跳出循环
            break
          }
        }
      }
      // 如果查了一圈，发现所有的上游 computed 虽然依赖变了，但是它们的“计算返回值”都没变
      // 那么当前 effect 就可以松一口气，把自己标记为“不脏”（NotDirty），不需要重新执行啦
      if (this._dirtyLevel === DirtyLevels.QueryingDirty) {
        this._dirtyLevel = DirtyLevels.NotDirty
      }
      // 恢复外部正常的依赖收集状态
      resetTracking()
    }
    // 最后返回：判断当前的脏级别是否达到了真正的 Dirty 级别
    return this._dirtyLevel >= DirtyLevels.Dirty
  }

  public set dirty(v) {
    // v为true, 那么就是一个脏值, false就是一个非脏值
    this._dirtyLevel = v ? DirtyLevels.Dirty : DirtyLevels.NotDirty
  }
  // 这是ReactiveEffect的run方法
  run() {
    // computed: 运行过一次就变成不是脏值了(不再是“脏”状态)
    // 这对于 computed 属性来说尤为重要，因为它们的值只在依赖发生变化时才需要重新计算。
    this._dirtyLevel = DirtyLevels.NotDirty
    // 不是 active 的(active=false,执行了stop方法), 直接执行即可, 不需要做依赖收集
    if (!this.active) {
      return this.fn()
    }
    // 保存上一次是否应该收集依赖的(解决嵌套effect/组件嵌套使用的)
    let lastShouldTrack = shouldTrack
    // 保存上一次的activeEffect(解决嵌套effect/组件嵌套使用的)
    let lastEffect = activeEffect
    // try { ... } finally { ... } 的语义就是：
    // “我不管这段代码成不成功，哪怕它报错了，在它把错误往外抛之前，我必须先把我自己借用的全局环境给收拾干净。”
    try {
      shouldTrack = true
      // 这里是将当前的reactiveEffect赋值给了activeEffect
      // 所以全局的activeEffect就有值了, 那么我们收集依赖的时候就可以使用activeEffect了
      activeEffect = this
      this._runnings++ // 记录是否在运行, 运行完会--
      // 在执行真正的effect函数之前, 先将上一次的清除掉
      // 为什么? 因为如果我们使用v-if/else依赖的是不同的数据, 获取某些数据在执行后就被移除了
      preCleanupEffect(this)
      // 执行过程中会重新收集依赖
      return this.fn()
    } finally {
      // 如果后续还有多余的不再使用的依赖, 那么直接清除掉
      // 第一次的依赖: {name, age, height, address}
      // 第二次的依赖: { name, age }, 那么height/address就需要清除掉
      postCleanupEffect(this)
      this._runnings--
      // 执行完操作后再赋值给activeEffect
      activeEffect = lastEffect
      shouldTrack = lastShouldTrack
    }
  }

  stop() {
    if (this.active) {
      preCleanupEffect(this)
      postCleanupEffect(this)
      this.onStop && this.onStop()
      this.active = false
    }
  }
}

function triggerComputed(computed: ComputedRefImpl<any>) {
  return computed.value
}

function preCleanupEffect(effect: ReactiveEffect) {
  effect._trackId++
  effect._depsLength = 0
}

function postCleanupEffect(effect: ReactiveEffect) {
  // 发现effect.deps的长度大于effect._depsLength
  if (effect.deps.length > effect._depsLength) {
    // 从effect._depsLength开始遍历, 后续全部删除
    for (let i = effect._depsLength; i < effect.deps.length; i++) {
      // 调用cleanupDepEffect清理dep的依赖
      cleanupDepEffect(effect.deps[i], effect)
    }
    // 直接设置effect.deps的数组长度即可
    effect.deps.length = effect._depsLength
  }
}

function cleanupDepEffect(dep: Dep, effect: ReactiveEffect) {
  const trackId = dep.get(effect)
  // 只有 dep 里的轮次落后于当前轮次 时，才说明这个依赖是过期的，才从 dep 里删掉 effect
  if (trackId !== undefined && effect._trackId !== trackId) {
    // 从dep中删除effect(effect是作为dep的key)
    dep.delete(effect)
    if (dep.size === 0) {
      // 如果size已经为0, 那么直接把dep的依赖删除掉(从depsMap中删除/ref的dep设为undefined)
      dep.cleanup()
    }
  }
}

export interface DebuggerOptions {
  onTrack?: (event: DebuggerEvent) => void
  onTrigger?: (event: DebuggerEvent) => void
}

export interface ReactiveEffectOptions extends DebuggerOptions {
  lazy?: boolean
  scheduler?: EffectScheduler
  scope?: EffectScope
  allowRecurse?: boolean
  onStop?: () => void
}

export interface ReactiveEffectRunner<T = any> {
  (): T
  effect: ReactiveEffect
}

/**
 * Registers the given function to track reactive updates.
 *
 * The given function will be run once immediately. Every time any reactive
 * property that's accessed within it gets updated, the function will run again.
 *
 * @param fn - The function that will track reactive updates.
 * @param options - Allows to control the effect's behaviour.
 * @returns A runner that can be used to control the effect after creation.
 */
export function effect<T = any>(
  fn: () => T,
  // 可以自己来控制effect的行为(比如说传入{ scheduler: () => {} })
  // 这样可以覆盖ReactiveEffect的scheduler而执行自己的scheduler
  options?: ReactiveEffectOptions,
): ReactiveEffectRunner {
  // 这两行代码是为了处理一种“套娃”的边缘情况：即开发者把一个已经被 effect 包装过的 runner 函数，再次传给了 effect。
  // 判断是不是已经是一个ReactiveEffect的副作用函数了, 如果是的话就从里面提取出来
  // const runner1 = effect(() => console.log('hello'));
  // const runner2 = effect(runner1); // 把上面返回的 runner 再次作为 fn 传入
  if ((fn as ReactiveEffectRunner).effect instanceof ReactiveEffect) {
    fn = (fn as ReactiveEffectRunner).effect.fn
  }
  // 调用一次effect函数, 会根据传入的fn, 创建一个新的ReactiveEffect对象: _effect
  // 根据fn -> _effect对象
  // fn会变成_effect对象的fn属性
  /**
    _effect对象内部的scheduler 就是
    () => {
      if (_effect.dirty) {
        _effect.run()
      }
    }
    那么也就意味着, 当内部执行scheduler的时候, 它会回头调用_effect的run, 而run方法内部, 会调用fn
    意味着: scheduler() => run() => fn()
    如何执行: 那么之后我们如果想要重新执行fn函数, 只需要执行scheduler就可以了
    当然中间还有其他的一些优化细节, 后续我们再讨论.
   */
  const _effect = new ReactiveEffect(fn, NOOP, () => {
    if (_effect.dirty) {
      _effect.run()
    }
  })
  ;(_effect as any).type = "effect function"
  if (options) {
    // 直接将options添加到_effect对象上了
    extend(_effect, options)
    // 判断是否有scope(方便一起来控制它们的)
    if (options.scope) recordEffectScope(_effect, options.scope)
  }
  // 没有options或者没有设置lazy选项, 那么就执行一次
  if (!options || !options.lazy) {
    // 非lazy状态下会执行一次_effect.run()
    _effect.run()
  }
  const runner = _effect.run.bind(_effect) as ReactiveEffectRunner
  runner.effect = _effect
  // 返回runner是让外界可以自己来运行run来执行effect
  return runner
}

/**
 * Stops the effect associated with the given runner.
 *
 * @param runner - Association with the effect to stop tracking.
 */
export function stop(runner: ReactiveEffectRunner) {
  runner.effect.stop()
}

export let shouldTrack = true
export let pauseScheduleStack = 0

const trackStack: boolean[] = []

/**
 * Temporarily pauses tracking.
 */
export function pauseTracking() {
  trackStack.push(shouldTrack)
  shouldTrack = false
}

/**
 * Re-enables effect tracking (if it was paused).
 */
export function enableTracking() {
  trackStack.push(shouldTrack)
  shouldTrack = true
}

/**
 * Resets the previous global effect tracking state.
 */
export function resetTracking() {
  const last = trackStack.pop()
  shouldTrack = last === undefined ? true : last
}

export function pauseScheduling() {
  pauseScheduleStack++
}

export function resetScheduling() {
  pauseScheduleStack--
  while (!pauseScheduleStack && queueEffectSchedulers.length) {
    queueEffectSchedulers.shift()!()
  }
}

/**
 * 这里的dep肯定会记录effect
 * 同时effect中也有一个deps用来记录dep
 */
export function trackEffect(
  effect: ReactiveEffect, // 当前活跃的effect
  dep: Dep, // 当前的依赖项
  debuggerEventExtraInfo?: DebuggerEventExtraInfo,
) {
  // 当前依赖项没有追踪该effect的_trackId
  // 如果相等, 说明已经收集了, 比如{{message}}{{message}}这种多次使用的情况
  if (dep.get(effect) !== effect._trackId) {
    // 将effect添加到dep中, 并且给依赖项effect设置_trackId
    dep.set(effect, effect._trackId)
    // 获取当前依赖项数组的对应顺序的dep(这是上一次fn函数在执行的时候收集的dep)
    const oldDep = effect.deps[effect._depsLength]
    if (oldDep !== dep) {
      // 语义：
      // oldDep 和 dep 不相等，这意味着 effect 第一次访问这个数据，或者访问了新的数据。这就像你在看一个网页：
      // 第一次看的时候：oldDep 是 undefined，新的是 pageA 的数据。你需要建立“正在看 pageA”的联系。
      // 然后你切换到另一个页面：oldDep 是 pageA 的数据，新的是 pageB 的数据。现在“正在看 pageA”这个联系就没用了，需要换成“正在看 pageB”。
      // 如果不清理 oldDep，当 pageA 更新时，你还会以为自己在看 pageA，从而导致页面显示错误的信息。
      if (oldDep) {
        // 清除旧的依赖关系
        cleanupDepEffect(oldDep, effect)
      }
      // 将新的dep添加到数组中, 并且effect._depsLength长度++
      // (这里没有使用push, 而是直接往数组的最后一个位置添加dep, 因为可以一次性做两个操作)
      effect.deps[effect._depsLength++] = dep
    } else {
      // 如果最后一个dep是当前的依赖项, 增加数组的长度
      effect._depsLength++
    }
    if (__DEV__) {
      // eslint-disable-next-line no-restricted-syntax
      effect.onTrack?.(extend({ effect }, debuggerEventExtraInfo!))
    }
  }
}

const queueEffectSchedulers: EffectScheduler[] = []

export function triggerEffects(
  dep: Dep,
  dirtyLevel: DirtyLevels,
  debuggerEventExtraInfo?: DebuggerEventExtraInfo,
) {
  // 暂停调度
  pauseScheduling()
  // 遍历所有的keys, 因为keys就是effect, 执行它们
  for (const effect of dep.keys()) {
    // dep.get(effect) is very expensive, we need to calculate it lazily and reuse the result
    // dep.get(effect) 的开销很大，我们需要延迟计算并复用结果
    let tracking: boolean | undefined
    // 控制computed是否应该执行的
    if (
      effect._dirtyLevel < dirtyLevel &&
      // tracking: 判断该 effect 是否仍然有效依赖当前属性 - if 分支切换的时候需要重新计算
      (tracking ??= dep.get(effect) === effect._trackId)
    ) {
      effect._shouldSchedule ||= effect._dirtyLevel === DirtyLevels.NotDirty
      // 给dirtyLevel赋值新值
      effect._dirtyLevel = dirtyLevel
    }
    if (
      effect._shouldSchedule &&
      (tracking ??= dep.get(effect) === effect._trackId)
    ) {
      if (__DEV__) {
        // eslint-disable-next-line no-restricted-syntax
        effect.onTrigger?.(extend({ effect }, debuggerEventExtraInfo))
      }
      // 执行trigger(默认是空函数)，在 computed 中会用来触发依赖更新
      effect.trigger()
      if (
        (!effect._runnings || effect.allowRecurse) &&
        effect._dirtyLevel !== DirtyLevels.MaybeDirty_ComputedSideEffect
      ) {
        effect._shouldSchedule = false
        if (effect.scheduler) {
          // 将effect.scheduler加入到调度队列中
          queueEffectSchedulers.push(effect.scheduler)
        }
      }
    }
  }
  // 恢复执行时, 就会执行queueEffectSchedulers中的函数
  resetScheduling()
}
