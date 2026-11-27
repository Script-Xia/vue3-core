import {
  type ComputedRef,
  type DebuggerOptions,
  type EffectScheduler,
  ReactiveEffect,
  ReactiveFlags,
  type ReactiveMarker,
  type Ref,
  getCurrentScope,
  isReactive,
  isRef,
  isShallow,
} from '@vue/reactivity'
import { type SchedulerJob, queueJob } from './scheduler'
import {
  EMPTY_OBJ,
  NOOP,
  extend,
  hasChanged,
  isArray,
  isFunction,
  isMap,
  isObject,
  isPlainObject,
  isSet,
  isString,
  remove,
} from '@vue/shared'
import {
  type ComponentInternalInstance,
  currentInstance,
  isInSSRComponentSetup,
  setCurrentInstance,
} from './component'
import {
  ErrorCodes,
  callWithAsyncErrorHandling,
  callWithErrorHandling,
} from './errorHandling'
import { queuePostRenderEffect } from './renderer'
import { warn } from './warning'
import { DeprecationTypes } from './compat/compatConfig'
import { checkCompatEnabled, isCompatEnabled } from './compat/compatConfig'
import type { ObjectWatchOptionItem } from './componentOptions'
import { useSSRContext } from './helpers/useSsrContext'

export type WatchEffect = (onCleanup: OnCleanup) => void

export type WatchSource<T = any> = Ref<T> | ComputedRef<T> | (() => T)

export type WatchCallback<V = any, OV = any> = (
  value: V,
  oldValue: OV,
  onCleanup: OnCleanup,
) => any

type MaybeUndefined<T, I> = I extends true ? T | undefined : T

type MapSources<T, Immediate> = {
  [K in keyof T]: T[K] extends WatchSource<infer V>
    ? MaybeUndefined<V, Immediate>
    : T[K] extends object
      ? MaybeUndefined<T[K], Immediate>
      : never
}

export type OnCleanup = (cleanupFn: () => void) => void

export interface WatchOptionsBase extends DebuggerOptions {
  flush?: 'pre' | 'post' | 'sync'
}

export interface WatchOptions<Immediate = boolean> extends WatchOptionsBase {
  immediate?: Immediate
  deep?: boolean
  once?: boolean
}

export type WatchStopHandle = () => void

// Simple effect.
export function watchEffect(
  effect: WatchEffect,
  options?: WatchOptionsBase,
): WatchStopHandle {
  // 本质上还是调用doWatch, 但是cb为null
  // effect => source
  // options => options
  return doWatch(effect, null, options)
}

export function watchPostEffect(
  effect: WatchEffect,
  options?: DebuggerOptions,
) {
  return doWatch(
    effect,
    null,
    __DEV__ ? extend({}, options as any, { flush: 'post' }) : { flush: 'post' },
  )
}

export function watchSyncEffect(
  effect: WatchEffect,
  options?: DebuggerOptions,
) {
  return doWatch(
    effect,
    null,
    __DEV__ ? extend({}, options as any, { flush: 'sync' }) : { flush: 'sync' },
  )
}

// initial value for watchers to trigger on undefined initial values
const INITIAL_WATCHER_VALUE = {}

type MultiWatchSources = (WatchSource<unknown> | object)[]

// NOTE: 这些重载的函数都是做什么的?看懂他的TS类型
// overload: single source + cb
export function watch<T, Immediate extends Readonly<boolean> = false>(
  source: WatchSource<T>,
  cb: WatchCallback<T, MaybeUndefined<T, Immediate>>,
  options?: WatchOptions<Immediate>,
): WatchStopHandle

// overload: reactive array or tuple of multiple sources + cb
export function watch<
  T extends Readonly<MultiWatchSources>,
  Immediate extends Readonly<boolean> = false,
>(
  sources: readonly [...T] | T,
  cb: [T] extends [ReactiveMarker]
    ? WatchCallback<T, MaybeUndefined<T, Immediate>>
    : WatchCallback<MapSources<T, false>, MapSources<T, Immediate>>,
  options?: WatchOptions<Immediate>,
): WatchStopHandle

// overload: array of multiple sources + cb
export function watch<
  T extends MultiWatchSources,
  Immediate extends Readonly<boolean> = false,
>(
  sources: [...T],
  cb: WatchCallback<MapSources<T, false>, MapSources<T, Immediate>>,
  options?: WatchOptions<Immediate>,
): WatchStopHandle

// overload: watching reactive object w/ cb
export function watch<
  T extends object,
  Immediate extends Readonly<boolean> = false,
>(
  source: T,
  cb: WatchCallback<T, MaybeUndefined<T, Immediate>>,
  options?: WatchOptions<Immediate>,
): WatchStopHandle

// implementation
export function watch<T = any, Immediate extends Readonly<boolean> = false>(
  source: T | WatchSource<T>, // 监听的数据源
  cb: any, // 回调函数
  options?: WatchOptions<Immediate>, // 其他选项
): WatchStopHandle {
  // dev环境判断
  if (__DEV__ && !isFunction(cb)) {
    warn(
      `\`watch(fn, options?)\` signature has been moved to a separate API. ` +
        `Use \`watchEffect(fn, options?)\` instead. \`watch\` now only ` +
        `supports \`watch(source, cb, options?) signature.`,
    )
  }
  // 本质上是去调用一个doWatch函数, 并且传入三个参数
  return doWatch(source as any, cb, options)
}

function doWatch(
  source: WatchSource | WatchSource[] | WatchEffect | object,
  cb: WatchCallback | null,
  {
    immediate,
    deep,
    flush,
    once,
    onTrack,
    onTrigger,
  }: WatchOptions = EMPTY_OBJ,
): WatchStopHandle {
  // 对options中的once的处理
  // once表示只执行一次, 执行完就就调用unwatch停止监听了
  if (cb && once) {
    const _cb = cb
    cb = (...args) => {
      _cb(...args)
      unwatch()
    }
  }

  // TODO remove in 3.5
  if (__DEV__ && deep !== void 0 && typeof deep === 'number') {
    warn(
      `watch() "deep" option with number value will be used as watch depth in future versions. ` +
        `Please use a boolean instead to avoid potential breakage.`,
    )
  }

  // watchEffect 的 options 中不接收 immediate / deep / once 这几个参数
  if (__DEV__ && !cb) {
    if (immediate !== undefined) {
      warn(
        `watch() "immediate" option is only respected when using the ` +
          `watch(source, callback, options?) signature.`,
      )
    }
    if (deep !== undefined) {
      warn(
        `watch() "deep" option is only respected when using the ` +
          `watch(source, callback, options?) signature.`,
      )
    }
    if (once !== undefined) {
      warn(
        `watch() "once" option is only respected when using the ` +
          `watch(source, callback, options?) signature.`,
      )
    }
  }

  const warnInvalidSource = (s: unknown) => {
    warn(
      `Invalid watch source: `,
      s,
      `A watch source can only be a getter/effect function, a ref, ` +
        `a reactive object, or an array of these types.`,
    )
  }
  // 获取当前组件的实例, 用于错误处理和调试
  const instance = currentInstance
  // reactive 依赖收集：deep 三态，不能用 !deep（undefined 与 false 语义不同）
  // true → 此处不 traverse，交给下方包装的 getter；false → 深度 1；undefined → 默认深度 Infinity
  const reactiveGetter = (source: object) =>
    deep === true
      ? source
      : traverse(source, deep === false ? 1 : undefined)

  let getter: () => any
  // 是否是浅层 ref 或者 reactive
  // forceTrigger: 标识是否强制触发 cb 回调。
  // 原因 1 (reactive): 对于 reactive 对象，修改内部属性时对象引用不会改变 (newValue === oldValue)。
  // 原因 2 (shallowRef): 当通过 triggerRef(shallow) 手动触发更新时（例如修改了 shallow.value.a = 2 后调用 triggerRef(shallow)），
  //                    重新获取的 newValue 和 oldValue 依然是同一个对象引用 (newValue === oldValue)。
  // 如果单纯依靠 hasChanged(newValue, oldValue) 对比会返回 false 导致 cb 无法触发，因此需要 forceTrigger 强制放行。
  let forceTrigger = false
  // 是否是多源(数组)
  let isMultiSource = false
  // 根据source的类型, 获取getter
  if (isRef(source)) {
    getter = () => source.value
    forceTrigger = isShallow(source)
  } else if (isReactive(source)) {
    // reactive 类就使用 reactiveGetter
    getter = () => reactiveGetter(source)
    forceTrigger = true
  } else if (isArray(source)) {
    isMultiSource = true
    forceTrigger = source.some(s => isReactive(s) || isShallow(s))
    getter = () =>
      source.map(s => {
        if (isRef(s)) {
          return s.value
        } else if (isReactive(s)) {
          return reactiveGetter(s)
        } else if (isFunction(s)) {
          return callWithErrorHandling(s, instance, ErrorCodes.WATCH_GETTER)
        } else {
          __DEV__ && warnInvalidSource(s)
        }
      })
  } else if (isFunction(source)) {
    if (cb) {
      // getter with cb
      getter = () =>
        callWithErrorHandling(source, instance, ErrorCodes.WATCH_GETTER)
    } else {
      // no cb -> simple effect
      // watchEffect的情况
      // 那么就意味着, 当数据发生变化时, 执行 getter 就可以了
      getter = () => {
        if (cleanup) {
          cleanup()
        }
        return callWithAsyncErrorHandling(
          source,
          instance,
          ErrorCodes.WATCH_CALLBACK,
          [onCleanup],
        )
      }
    }
  } else {
    getter = NOOP
    __DEV__ && warnInvalidSource(source)
  }

  // 2.x array mutation watch compat
  if (__COMPAT__ && cb && !deep) {
    const baseGetter = getter
    getter = () => {
      const val = baseGetter()
      if (
        isArray(val) &&
        checkCompatEnabled(DeprecationTypes.WATCH_ARRAY, instance)
      ) {
        traverse(val)
      }
      return val
    }
  }

  // deep===true：每次执行 getter 后再 traverse，与上方 reactiveGetter 分工
  if (cb && deep) {
    const baseGetter = getter
    getter = () => traverse(baseGetter())
  }

  // 清理函数, 我们可以在cb的第三个参数传入这个参数: (newVal, oldVal, onCleanup) {}
  // 注：首次执行 cb 时调用 onCleanup(fn) 仅仅是将 fn 包装后赋值给 cleanup（以及 effect.onStop），不会立即执行 fn。
  // cleanup 只有在第二次（及后续）调用 cb 之前（执行 if (cleanup) cleanup()）或者 watcher 停止时才会被执行。
  let cleanup: (() => void) | undefined
  let onCleanup: OnCleanup = (fn: () => void) => {
    cleanup = effect.onStop = () => {
      callWithErrorHandling(fn, instance, ErrorCodes.WATCH_CLEANUP)
      cleanup = effect.onStop = undefined
    }
  }

  // in SSR there is no need to setup an actual effect, and it should be noop
  // unless it's eager or sync flush
  let ssrCleanup: (() => void)[] | undefined
  if (__SSR__ && isInSSRComponentSetup) {
    // we will also not call the invalidate callback (+ runner is not set up)
    onCleanup = NOOP
    if (!cb) {
      getter()
    } else if (immediate) {
      callWithAsyncErrorHandling(cb, instance, ErrorCodes.WATCH_CALLBACK, [
        getter(),
        isMultiSource ? [] : undefined,
        onCleanup,
      ])
    }
    if (flush === 'sync') {
      const ctx = useSSRContext()!
      ssrCleanup = ctx.__watcherHandles || (ctx.__watcherHandles = [])
    } else {
      return NOOP
    }
  }

  // 初始化旧值
  let oldValue: any = isMultiSource
    ? new Array((source as []).length).fill(INITIAL_WATCHER_VALUE)
    : INITIAL_WATCHER_VALUE
  // 创建一个调度器的job
  const job: SchedulerJob = () => {
    // 不是激活状态, 或者不是脏的(依赖的数据没有发生变化), 那么直接返回
    if (!effect.active || !effect.dirty) {
      return
    }
    // cb有值, 那么是watch, 没有值, 那么是watchEffect
    if (cb) {
      // watch(source, cb)
      // 执行effect.run(), 获取它的新值 => getter
      const newValue = effect.run()
      // 判断是否需要触发更新
      // deep: 深度监听
      // forceTrigger: 是否是浅层 ref 或者 reactive
      // isMultiSource: 是否是多源(数组)
      // hasChanged: 值是否发生改变
      if (
        deep ||
        forceTrigger ||
        (isMultiSource
          ? (newValue as any[]).some((v, i) => hasChanged(v, oldValue[i]))
          : hasChanged(newValue, oldValue)) ||
        (__COMPAT__ &&
          isArray(newValue) &&
          isCompatEnabled(DeprecationTypes.WATCH_ARRAY, instance))
      ) {
        // cleanup before running cb again
        // 是否注册了cleanup函数, 注册了那么就会执行
        if (cleanup) {
          cleanup()
        }
        // 调用callWithAsyncErrorHandling来执行cb函数
        callWithAsyncErrorHandling(cb, instance, ErrorCodes.WATCH_CALLBACK, [
          newValue,
          // pass undefined as the old value when it's changed for the first time
          // 第一次监听的时候, 那么oldValue就是undefined/[]
          oldValue === INITIAL_WATCHER_VALUE
            ? undefined
            : isMultiSource && oldValue[0] === INITIAL_WATCHER_VALUE
              ? []
              : oldValue,
          onCleanup,
        ])
        // 更新oldValue
        oldValue = newValue
      }
    } else {
      // watchEffect
      // 没有传入cb那么就是一个watchEffect，只需要执行 getter 函数
      effect.run()
    }
  }

  // important: mark the job as a watcher callback so that scheduler knows
  // it is allowed to self-trigger (#1727)
  // allowRecurse: 允许递归触发。调度器在 queueJob 内部默认会对正在运行的 job 去重防死循环。
  // 设置 job.allowRecurse = !!cb 允许 watcher 在 cb 内部修改依赖并再次递归触发自己，而 watchEffect 默认不允许。
  job.allowRecurse = !!cb
  // 调度的scheduler, 会根据我们传入的flush决定在什么时候调度
  let scheduler: EffectScheduler
  if (flush === 'sync') { // 同步
    scheduler = job as any // the scheduler function gets called directly
  } else if (flush === 'post') { // 渲染后
    scheduler = () => queuePostRenderEffect(job, instance && instance.suspense)
  } else { // 渲染前
    // default: 'pre'
    job.pre = true
    // 根据组件实例 id 决定调度的优先级
    if (instance) job.id = instance.uid
    scheduler = () => queueJob(job)
  }

  // 创建一个ReactiveEffect对象, 并且传入getter(fn)
  // scheduler是谁呢? scheduler就是要执行的job
  // 但是scheduler的执行时机和我们的flush设置有关系
  const effect = new ReactiveEffect(getter, NOOP, scheduler)

  /**
     重要: 逻辑关系
     1.依赖数据发生变化时, 执行scheduler
     2.scheduler可以根据不同的时机执行effect.run()和cb
     3.effect.run()中本质上执行的是getter获取到新的value
     4.执行cb时, 会使用getter的返回值, 传入cb中
   */

  const scope = getCurrentScope()
  const unwatch = () => {
    effect.stop()
    if (scope) {
      remove(scope.effects, effect)
    }
  }

  if (__DEV__) {
    effect.onTrack = onTrack
    effect.onTrigger = onTrigger
  }

  // initial run
  // 初次运行cb
  if (cb) {
    // 如果是立即执行, 那么执行 job, 就会执行 cb 并收集依赖
    if (immediate) {
      job()
    } else {
      // 执行一次 run, 这样可以收集依赖
      oldValue = effect.run()
    }
  } else if (flush === 'post') {
    queuePostRenderEffect(
      effect.run.bind(effect),
      instance && instance.suspense,
    )
  } else {
    // watchEffect 执行的操作
    effect.run()
  }

  if (__SSR__ && ssrCleanup) ssrCleanup.push(unwatch)
  return unwatch
}

// this.$watch
export function instanceWatch(
  this: ComponentInternalInstance,
  source: string | Function,
  value: WatchCallback | ObjectWatchOptionItem,
  options?: WatchOptions,
): WatchStopHandle {
  const publicThis = this.proxy as any
  const getter = isString(source)
    ? source.includes('.')
      ? createPathGetter(publicThis, source)
      : () => publicThis[source]
    : source.bind(publicThis, publicThis)
  let cb
  if (isFunction(value)) {
    cb = value
  } else {
    cb = value.handler as Function
    options = value
  }
  const reset = setCurrentInstance(this)
  const res = doWatch(getter, cb.bind(publicThis), options)
  reset()
  return res
}

export function createPathGetter(ctx: any, path: string) {
  const segments = path.split('.')
  return () => {
    let cur = ctx
    for (let i = 0; i < segments.length && cur; i++) {
      cur = cur[segments[i]]
    }
    return cur
  }
}

/**
 * 深度访问 value 的每个可达属性，在 watch 的 getter 执行阶段触发依赖收集。
 *
 * 原理：读取 reactive/ref 时会走 getter → track()，把当前 ReactiveEffect 记为依赖；
 * 因此「遍历访问」等价于「把子路径上的依赖都收集进当前 effect」。
 *
 * @param value  待遍历的值（多为 reactive 对象）
 * @param depth  剩余遍历层数；默认 Infinity 表示尽可能深，1 表示只访问一层（deep: false）
 * @param seen   已访问对象集合，防止循环引用导致死递归
 * @returns      原样返回 value，便于在 getter 链中继续使用
 */
export function traverse(
  value: unknown,
  depth = Infinity,
  seen?: Set<unknown>,
) {
  // 终止：层数用尽 / 非对象 / 标记为 SKIP 的值（如 markRaw、第三方实例）
  if (depth <= 0 || !isObject(value) || (value as any)[ReactiveFlags.SKIP]) {
    return value
  }

  // 循环引用：同一对象在一条遍历链上只处理一次
  seen = seen || new Set()
  if (seen.has(value)) {
    return value
  }
  seen.add(value)

  // 进入当前层后，向子级传递的剩余深度减 1
  depth--
  if (isRef(value)) {
    // 访问 .value 会收集 ref 本身；若 value 仍是对象则继续向下
    traverse(value.value, depth, seen)
  } else if (isArray(value)) {
    // 下标访问会收集数组的 length / index 依赖
    for (let i = 0; i < value.length; i++) {
      traverse(value[i], depth, seen)
    }
  } else if (isSet(value) || isMap(value)) {
    // forEach 会触发 ITERATE 类依赖，从而监听集合增删
    value.forEach((v: any) => {
      traverse(v, depth, seen)
    })
  } else if (isPlainObject(value)) {
    // 普通对象：枚举 string key
    for (const key in value) {
      traverse(value[key], depth, seen)
    }
    // 可枚举的 Symbol key 也要访问（与 reactive 代理行为一致）
    for (const key of Object.getOwnPropertySymbols(value)) {
      if (Object.prototype.propertyIsEnumerable.call(value, key)) {
        traverse(value[key as any], depth, seen)
      }
    }
  }
  return value
}
