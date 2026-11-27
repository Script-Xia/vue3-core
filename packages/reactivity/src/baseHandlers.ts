import {
  type Target,
  isReadonly,
  isShallow,
  reactive,
  reactiveMap,
  readonly,
  readonlyMap,
  shallowReactiveMap,
  shallowReadonlyMap,
  toRaw,
} from './reactive'
import { ReactiveFlags, TrackOpTypes, TriggerOpTypes } from './constants'
import {
  pauseScheduling,
  pauseTracking,
  resetScheduling,
  resetTracking,
} from './effect'
import { ITERATE_KEY, track, trigger } from './reactiveEffect'
import {
  hasChanged,
  hasOwn,
  isArray,
  isIntegerKey,
  isObject,
  isSymbol,
  makeMap,
} from '@vue/shared'
import { isRef } from './ref'
import { warn } from './warning'

// 不可跟踪的key, 比如__proto__,__v_isRef,__isVue
// 函数柯里化: 将一个多参数的函数转换为一系列的单参数函数，分步传递参数，每次传递一个参数，得到一个更窄化、更具体的函数
const isNonTrackableKeys = /*#__PURE__*/ makeMap(`__proto__,__v_isRef,__isVue`)

const builtInSymbols = new Set(
  /*#__PURE__*/
  Object.getOwnPropertyNames(Symbol)
    // ios10.x Object.getOwnPropertyNames(Symbol) can enumerate 'arguments' and 'caller'
    // but accessing them on Symbol leads to TypeError because Symbol is a strict mode
    // function
    .filter(key => key !== 'arguments' && key !== 'caller')
    .map(key => (Symbol as any)[key])
    .filter(isSymbol),
)

const arrayInstrumentations = /*#__PURE__*/ createArrayInstrumentations()

function createArrayInstrumentations() {
  const instrumentations: Record<string, Function> = {}
  // instrument identity-sensitive Array methods to account for possible reactive
  // values
  // 重写/劫持与身份标识相关的数组查询方法，以处理可能存在的响应式值与原始值比对的问题
  ;(['includes', 'indexOf', 'lastIndexOf'] as const).forEach(key => {
    instrumentations[key] = function (this: unknown[], ...args: unknown[]) {
      // 获取原始的底层数组
      // 解决“响应式代理对象（Proxy）”与“原始对象（Raw）”的身份比对（Identity）不一致问题。
      const arr = toRaw(this) as any
      // 因为 Vue 内部是在“原始数组（Raw Array）”上运行这些方法的，绕过了 Proxy 代理，
      // 所以必须手动为每一个数组元素（索引）收集依赖。
      // 遍历整个数组，手动跟踪每个索引的 GET 操作，从而对每一个元素进行依赖收集
      for (let i = 0, l = this.length; i < l; i++) {
        track(arr, TrackOpTypes.GET, i + '')
      }
      // 1. 首先尝试使用用户传入的原始参数（可能是响应式对象）执行该方法
      const res = arr[key](...args)
      if (res === -1 || res === false) {
        // 2. 如果查找失败（未找到），则将所有参数通过 toRaw 转换为原始值再次运行该方法。
        // 这样可以确保不管用户传入的是响应式 proxy 还是原始对象，都能正确比对匹配。
        return arr[key](...args.map(toRaw))
      } else {
        return res
      }
    }
  })
  // instrument length-altering mutation methods to avoid length being tracked
  // which leads to infinite loops in some cases (#2137)
  // 重写/劫持会改变数组长度的修改方法，避免在执行这些方法时对 length 属性进行依赖追踪，
  // 从而防止在某些情况下（如在 effect 中 push）引发无限循环
  ;(['push', 'pop', 'shift', 'unshift', 'splice'] as const).forEach(key => {
    instrumentations[key] = function (this: unknown[], ...args: unknown[]) {
      // 暂停依赖收集，避免在执行方法（例如读取 length）时收集 length 的依赖
      pauseTracking()
      // 暂停副作用的调度，防止因修改 length 触发当前正在运行的副作用的重复调度
      pauseScheduling()
      // 调用底层原始数组的对应方法，并将 this 指向当前代理对象或数组本身以执行
      const res = (toRaw(this) as any)[key].apply(this, args)
      // 恢复副作用调度
      resetScheduling()
      // 恢复依赖收集
      resetTracking()
      return res
    }
  })
  return instrumentations
}

function hasOwnProperty(this: object, key: unknown) {
  // #10455 hasOwnProperty may be called with non-string values
  if (!isSymbol(key)) key = String(key)
  const obj = toRaw(this)
  track(obj, TrackOpTypes.HAS, key)
  return obj.hasOwnProperty(key as string)
}

class BaseReactiveHandler implements ProxyHandler<Target> {
  constructor(
    protected readonly _isReadonly = false,
    protected readonly _isShallow = false,
  ) {}

  get(target: Target, key: string | symbol, receiver: object) {
    const isReadonly = this._isReadonly,
      isShallow = this._isShallow
    // 判断key是否是响应对象/只读/浅层响应等
    // 调用 isReactive(proxy)的时候
    if (key === ReactiveFlags.IS_REACTIVE) {
      return !isReadonly
    } else if (key === ReactiveFlags.IS_READONLY) {
      // 调用 isReadonly(proxy)的时候
      return isReadonly
    } else if (key === ReactiveFlags.IS_SHALLOW) {
      // 调用 isShallow(proxy)的时候
      return isShallow
    } else if (key === ReactiveFlags.RAW) {
      // 判断是否是响应式对象
      // 调用 toRaw(proxy)的时候
      if (
        // 确认是 Vue 官方 proxy
        receiver ===
          (isReadonly
            ? isShallow
              ? shallowReadonlyMap
              : readonlyMap
            : isShallow
              ? shallowReactiveMap
              : reactiveMap
          ).get(target) ||
        // receiver is not the reactive proxy, but has the same prototype
        // this means the reciever is a user proxy of the reactive proxy
        // 确认是 直接包在 reactive 外的用户 Proxy，且未破坏原型链
        // 确保 toRaw 能够对“在 Vue Proxy 外层包裹了自定义 Proxy 的对象”正常解包，
        // 同时防止“继承自响应式对象的普通对象”错误地把父级原型的原始对象当作自己的原始对象。
        Object.getPrototypeOf(target) === Object.getPrototypeOf(receiver)
      ) {
        return target
      }
      // early return undefined
      return
    }

    // 判断是否是数组类型
    const targetIsArray = isArray(target)

    if (!isReadonly) {
      // 如果是数组类型, 并且key是一些数组特有的操作, 会使用arrayInstrumentations来处理
      // arrayInstrumentations 是一个对象, 里面存储了数组特有的操作, 比如push/pop/shift/unshift/splice等
      if (targetIsArray && hasOwn(arrayInstrumentations, key)) {
        return Reflect.get(arrayInstrumentations, key, receiver)
      }
      if (key === 'hasOwnProperty') {
        return hasOwnProperty
      }
    }

    // 直接从原生对象上获取res
    const res = Reflect.get(target, key, receiver)
    // 如果是Symbol并且是builtInSymbols(内建符号), 或者其他不可跟踪的key, 那么直接返回, 不收集依赖
    if (isSymbol(key) ? builtInSymbols.has(key) : isNonTrackableKeys(key)) {
      return res
    }
    // 不是只读属性
    if (!isReadonly) {
      // 调用track跟踪依赖
      track(target, TrackOpTypes.GET, key)
    }
    // 如果是isShallow, 那么不进行深层的代理
    if (isShallow) {
      return res
    }
    // ref自动解包：是ref, 并且key是一个数字, 那么返回res或者res.value
    if (isRef(res)) {
      // ref unwrapping - skip unwrap for Array + integer key.
      // 数组不自动解包的原因：
      // 1. 保证数组原生 API（如 indexOf, includes）的行为一致性
      // 2. 保持 TypeScript 类型系统的一致性
      // 3. 区分“数组数字索引”与“数组自定义属性”
      return targetIsArray && isIntegerKey(key) ? res : res.value
    }
    // 如果是一个对象类型, 那么进行对象的深层代理(key对应的res又是一个对象类型)
    if (isObject(res)) {
      // Convert returned value into a proxy as well. we do the isObject check
      // here to avoid invalid value warning. Also need to lazy access readonly
      // and reactive here to avoid circular dependency.
      return isReadonly ? readonly(res) : reactive(res)
    }

    return res
  }
}

class MutableReactiveHandler extends BaseReactiveHandler {
  constructor(isShallow = false) {
    super(false, isShallow)
  }

  set(
    target: object,
    key: string | symbol,
    value: unknown,
    receiver: object,
  ): boolean {
    // 先从target中获取旧的值(为了后续判断新值和旧值是否发生了变化, 还有ref/只读属性的特殊情况)
    let oldValue = (target as any)[key]
    // 看是否是浅层响应
    if (!this._isShallow) { // 深层响应模式
      // 旧的值是不是只读的属性
      const isOldValueReadonly = isReadonly(oldValue)
      if (!isShallow(value) && !isReadonly(value)) {
        // 不是只读的, 也不是浅层的, 那么都转化成原始的value
        oldValue = toRaw(oldValue)
        value = toRaw(value)
      }
      // 目标不是一个数组, 并且旧值是一个ref, 但是新值不是一个ref
      if (!isArray(target) && isRef(oldValue) && !isRef(value)) {
        if (isOldValueReadonly) { // 旧值是只读的, 直接返回false, 不允许修改
          return false
        } else { // 旧值是ref, 新值不是, 那么直接将oldValue.value = value即可
          oldValue.value = value
          return true
        }
      }
    } else {
      // in shallow mode, objects are set as-is regardless of reactive or not
    }
    // 判断key是否已经在target当中了
    const hadKey =
      isArray(target) && isIntegerKey(key)
        ? Number(key) < target.length
        : hasOwn(target, key)
    // 通过Reflect.set(设置新的值
    const result = Reflect.set(target, key, value, receiver)
    // don't trigger if target is something up in the prototype chain of original
    // 如果目标对象是receiver的原始对象, 那么才会触发更新
    if (target === toRaw(receiver)) {
      if (!hadKey) {
        // 新增属性, 触发ADD
        trigger(target, TriggerOpTypes.ADD, key, value)
      } else if (hasChanged(value, oldValue)) {
        // 修改属性的值, 触发SET
        trigger(target, TriggerOpTypes.SET, key, value, oldValue)
      }
    }
    return result
  }

  deleteProperty(target: object, key: string | symbol): boolean {
    const hadKey = hasOwn(target, key)
    const oldValue = (target as any)[key]
    const result = Reflect.deleteProperty(target, key)
    if (result && hadKey) {
      trigger(target, TriggerOpTypes.DELETE, key, undefined, oldValue)
    }
    return result
  }

  has(target: object, key: string | symbol): boolean {
    const result = Reflect.has(target, key)
    if (!isSymbol(key) || !builtInSymbols.has(key)) {
      track(target, TrackOpTypes.HAS, key)
    }
    return result
  }
  ownKeys(target: object): (string | symbol)[] {
    track(
      target,
      TrackOpTypes.ITERATE,
      isArray(target) ? 'length' : ITERATE_KEY,
    )
    return Reflect.ownKeys(target)
  }
}

class ReadonlyReactiveHandler extends BaseReactiveHandler {
  constructor(isShallow = false) {
    super(true, isShallow)
  }

  set(target: object, key: string | symbol) {
    if (__DEV__) {
      warn(
        `Set operation on key "${String(key)}" failed: target is readonly.`,
        target,
      )
    }
    return true
  }

  deleteProperty(target: object, key: string | symbol) {
    if (__DEV__) {
      warn(
        `Delete operation on key "${String(key)}" failed: target is readonly.`,
        target,
      )
    }
    return true
  }
}

export const mutableHandlers: ProxyHandler<object> =
  /*#__PURE__*/ new MutableReactiveHandler()

export const readonlyHandlers: ProxyHandler<object> =
  /*#__PURE__*/ new ReadonlyReactiveHandler()

export const shallowReactiveHandlers = /*#__PURE__*/ new MutableReactiveHandler(
  true,
)

// Props handlers are special in the sense that it should not unwrap top-level
// refs (in order to allow refs to be explicitly passed down), but should
// retain the reactivity of the normal readonly object.
export const shallowReadonlyHandlers =
  /*#__PURE__*/ new ReadonlyReactiveHandler(true)
