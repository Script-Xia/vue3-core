import { type DebuggerOptions, ReactiveEffect } from './effect'
import { type Ref, trackRefValue, triggerRefValue } from './ref'
import { NOOP, hasChanged, isFunction } from '@vue/shared'
import { toRaw } from './reactive'
import type { Dep } from './dep'
import { DirtyLevels, ReactiveFlags } from './constants'
import { warn } from './warning'

declare const ComputedRefSymbol: unique symbol

export interface ComputedRef<T = any> extends WritableComputedRef<T> {
  readonly value: T
  [ComputedRefSymbol]: true
}

export interface WritableComputedRef<T> extends Ref<T> {
  readonly effect: ReactiveEffect<T>
}

export type ComputedGetter<T> = (oldValue?: T) => T
export type ComputedSetter<T> = (newValue: T) => void

export interface WritableComputedOptions<T> {
  get: ComputedGetter<T>
  set: ComputedSetter<T>
}

export const COMPUTED_SIDE_EFFECT_WARN =
  `Computed is still dirty after getter evaluation,` +
  ` likely because a computed is mutating its own dependency in its getter.` +
  ` State mutations in computed getters should be avoided. ` +
  ` Check the docs for more details: https://vuejs.org/guide/essentials/computed.html#getters-should-be-side-effect-free`

export class ComputedRefImpl<T> {
  public dep?: Dep = undefined

  private _value!: T
  public readonly effect: ReactiveEffect<T>

  public readonly __v_isRef = true
  public readonly [ReactiveFlags.IS_READONLY]: boolean = false

  public _cacheable: boolean

  /**
   * Dev only
   */
  _warnRecursive?: boolean

  constructor(
    private getter: ComputedGetter<T>,
    private readonly _setter: ComputedSetter<T>,
    isReadonly: boolean,
    isSSR: boolean,
  ) {
    // 创建了一个 ReactiveEffect 对象，fn 本质是上 getter 函数
    this.effect = new ReactiveEffect(
      () => getter(this._value), // fn 函数：通过一个箭头函数调用 getter 并把之前的值传进去
      () => { // trigger
        // 当计算属性依赖的值发生变化时，就会重新触发 triggerRefValue
        // 比如 computed(() => this.firstname + this.lastname), firstname 发生改变
        return triggerRefValue(
          this,
          this.effect._dirtyLevel === DirtyLevels.MaybeDirty_ComputedSideEffect
            ? DirtyLevels.MaybeDirty_ComputedSideEffect
            : DirtyLevels.MaybeDirty,
        )
      }
    )
    ;(this.effect as any).type = "computed effect"
    // this.effect记录computed属性
    this.effect.computed = this
    // 在非SSR环境, 是active的, 并且是缓存的
    this.effect.active = this._cacheable = !isSSR
    // 记录是否是readonly
    this[ReactiveFlags.IS_READONLY] = isReadonly
  }

  // 这里是针对计算属性收集的依赖
  get value() {
    // the computed ref may get wrapped by other proxies e.g. readonly() #3376
    // 转化成原始值, 确保不是操作的代理对象
    const self = toRaw(this)
    // 如果计算属性发生了变化, 相关的副作用函数就要重新执行
    // fullname.value + fullname.value, run方法是否会执行两次呢(不会, 因为已经变成非脏值了)
    if (
      (!self._cacheable || self.effect.dirty) &&
      // 执行 run 方法后，会将返回值保存到 _value 中，会触发响应式变量的依赖收集，收集的依赖就是当前正在访问computed的副作用函数
      // 只要响应式变量发生变化，就会触发computed的triggerRefValue，把computed变成脏值
      hasChanged(self._value, (self._value = self.effect.run()!))
    ) {
      triggerRefValue(self, DirtyLevels.Dirty)
    }
    // 跟踪依赖computed的依赖
    trackRefValue(self)
    // 只有当前的level大于MaybeDirty_ComputedSideEffect(2), 也就是脏值, 才需要触发更新
    // 多次取值时, 只有第一次是脏值, 所以就只会执行一次
    if (self.effect._dirtyLevel >= DirtyLevels.MaybeDirty_ComputedSideEffect) {
      if (__DEV__ && (__TEST__ || this._warnRecursive)) {
        warn(COMPUTED_SIDE_EFFECT_WARN, `\n\ngetter: `, this.getter)
      }
      // 触发更新
      triggerRefValue(self, DirtyLevels.MaybeDirty_ComputedSideEffect)
    }
    return self._value
  }

  set value(newValue: T) {
    // 直接调用set就可以了
    this._setter(newValue)
  }

  // #region polyfill _dirty for backward compatibility third party code for Vue <= 3.3.x
  get _dirty() {
    return this.effect.dirty
  }

  set _dirty(v) {
    this.effect.dirty = v
  }
  // #endregion
}

/**
 * Takes a getter function and returns a readonly reactive ref object for the
 * returned value from the getter. It can also take an object with get and set
 * functions to create a writable ref object.
 *
 * @example
 * ```js
 * // Creating a readonly computed ref:
 * const count = ref(1)
 * const plusOne = computed(() => count.value + 1)
 *
 * console.log(plusOne.value) // 2
 * plusOne.value++ // error
 * ```
 *
 * ```js
 * // Creating a writable computed ref:
 * const count = ref(1)
 * const plusOne = computed({
 *   get: () => count.value + 1,
 *   set: (val) => {
 *     count.value = val - 1
 *   }
 * })
 *
 * plusOne.value = 1
 * console.log(count.value) // 0
 * ```
 *
 * @param getter - Function that produces the next value.
 * @param debugOptions - For debugging. See {@link https://vuejs.org/guide/extras/reactivity-in-depth.html#computed-debugging}.
 * @see {@link https://vuejs.org/api/reactivity-core.html#computed}
 */
export function computed<T>(
  getter: ComputedGetter<T>,
  debugOptions?: DebuggerOptions,
): ComputedRef<T>
export function computed<T>(
  options: WritableComputedOptions<T>,
  debugOptions?: DebuggerOptions,
): WritableComputedRef<T>
export function computed<T>(
  // getterOrOptions 可以是一个函数，也可以是一个包含 get 和 set 方法的对象。
  getterOrOptions: ComputedGetter<T> | WritableComputedOptions<T>,
  debugOptions?: DebuggerOptions,
  isSSR = false,
) {
  let getter: ComputedGetter<T>
  let setter: ComputedSetter<T>
  // getterOrOptions可以传入两种形式:
  // 对象: { get: function() {}, set: function(newValue) {} }
  // 函数: () => { } effect
  const onlyGetter = isFunction(getterOrOptions)
  // 只有getter并且是一个函数
  if (onlyGetter) {
    // 直接getterOrOptions复制给getter即可
    getter = getterOrOptions
    // 这个时候调用setter发出警告
    setter = __DEV__
      ? () => {
          warn('Write operation failed: computed value is readonly')
        }
      : NOOP
  } else {
    // else就是对象, 然后取出get/set
    getter = getterOrOptions.get
    setter = getterOrOptions.set
  }

  // 创建一个ComputedRefImpl对象, 并且待会儿返回出去
  const cRef = new ComputedRefImpl(getter, setter, onlyGetter || !setter, isSSR)
  // dev环境
  if (__DEV__ && debugOptions && !isSSR) {
    cRef.effect.onTrack = debugOptions.onTrack
    cRef.effect.onTrigger = debugOptions.onTrigger
  }
  // 返回computed属性
  return cRef as any
}
