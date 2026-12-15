import type { SuspenseBoundary } from './components/Suspense'
import type { VNode, VNodeNormalizedRef, VNodeNormalizedRefAtom } from './vnode'
import {
  EMPTY_OBJ,
  ShapeFlags,
  hasOwn,
  isArray,
  isFunction,
  isString,
  remove,
} from '@vue/shared'
import { isAsyncWrapper } from './apiAsyncComponent'
import { warn } from './warning'
import { isRef } from '@vue/reactivity'
import { ErrorCodes, callWithErrorHandling } from './errorHandling'
import type { SchedulerJob } from './scheduler'
import { queuePostRenderEffect } from './renderer'
import { getComponentPublicInstance } from './component'

/**
 * 处理模板 ref 的绑定、更新与卸载清理。
 *
 * 支持三种 ref 形式：
 * 1. 字符串 ref（如 `ref="inputEl"`）：同时写入 `owner.refs` 以及 `owner.setupState`（若存在同名绑定）
 * 2. 响应式 Ref 对象（如 `<script setup>` 编译生成的 `:ref="inputEl"`）：直接写入 `ref.value`
 * 3. 函数 ref（如 `:ref="(el, refs) => ..."`）：直接调用回调传入当前引用值与 `owner.refs`
 *
 * 同时也兼容合并后的多 ref 数组、`v-for` 中的数组收集（`rawRef.f`）、动态 ref 切换清理以及异步组件透传。
 *
 * @param rawRef         当前新 VNode 上规范化后的 ref 对象（或 ref 数组）
 * @param oldRawRef      旧 VNode 上的 ref 对象，用于更新时判断动态 ref 是否发生变化
 * @param parentSuspense 所属的 Suspense 边界，用于后置渲染队列调度
 * @param vnode          当前挂载/更新/卸载的目标 VNode
 * @param isUnmount      是否为卸载阶段（为 true 时清空或从 v-for 数组中移除对应引用）
 */
export function setRef(
  rawRef: VNodeNormalizedRef,
  oldRawRef: VNodeNormalizedRef | null,
  parentSuspense: SuspenseBoundary | null,
  vnode: VNode,
  isUnmount = false,
) {
  // 若同一个 VNode 上合并了多个 ref（如 cloneVNode 合并 ref），递归逐个处理
  if (isArray(rawRef)) {
    rawRef.forEach((r, i) =>
      setRef(
        r,
        oldRawRef && (isArray(oldRawRef) ? oldRawRef[i] : oldRawRef),
        parentSuspense,
        vnode,
        isUnmount,
      ),
    )
    return
  }

  // 异步组件包装器在挂载阶段无需设置 ref，模板 ref 会直接透传给内部加载完成的真实组件
  // （卸载阶段仍需继续向下执行以清空 ref）
  if (isAsyncWrapper(vnode) && !isUnmount) {
    return
  }

  // 计算目标引用值：有状态组件取其公共实例（exposed 或组件代理 proxy），普通元素取真实 DOM（vnode.el）
  const refValue =
    vnode.shapeFlag & ShapeFlags.STATEFUL_COMPONENT
      ? getComponentPublicInstance(vnode.component!)
      : vnode.el
  // 卸载时赋值为 null，挂载/更新时赋值为 refValue
  const value = isUnmount ? null : refValue

  // 解构出所属组件实例 owner（i）以及 ref 目标（r）
  const { i: owner, r: ref } = rawRef
  if (__DEV__ && !owner) {
    warn(
      `Missing ref owner context. ref cannot be used on hoisted vnodes. ` +
        `A vnode with ref must be created inside the render function.`,
    )
    return
  }
  const oldRef = oldRawRef && (oldRawRef as VNodeNormalizedRefAtom).r
  // 懒初始化 owner.refs（默认指向共享的 EMPTY_OBJ）
  const refs = owner.refs === EMPTY_OBJ ? (owner.refs = {}) : owner.refs
  const setupState = owner.setupState

  // 动态 ref 发生切换（如 :ref="flag ? 'a' : 'b'"）：先将旧的 ref 引用置空
  if (oldRef != null && oldRef !== ref) {
    if (isString(oldRef)) {
      refs[oldRef] = null
      if (hasOwn(setupState, oldRef)) {
        setupState[oldRef] = null
      }
    } else if (isRef(oldRef)) {
      oldRef.value = null
    }
  }

  if (isFunction(ref)) {
    // 函数形式 ref：直接通过错误处理包装器调用，传入当前值与组件 refs 对象
    callWithErrorHandling(ref, owner, ErrorCodes.FUNCTION_REF, [value, refs])
  } else {
    const _isString = isString(ref)
    const _isRef = isRef(ref)
    if (_isString || _isRef) {
      // 实际执行赋值/清理的函数
      const doSet = () => {
        if (rawRef.f) {
          // v-for 场景（ref_for）：将多个元素/组件实例收集到同一个数组中
          // 字符串 ref 优先读 setupState[ref]（响应式 Proxy 数组）
          //  - 避免直接操作 refs[ref] 的原始数组导致 push/remove 丢失响应式（#6697）
          //  - 复用/同步用户在 setup 中维护的数组
          const existing = _isString
            ? hasOwn(setupState, ref)
              ? setupState[ref]
              : refs[ref]
            : ref.value
          if (isUnmount) {
            // 卸载时从数组中移除当前项
            isArray(existing) && remove(existing, refValue)
          } else {
            if (!isArray(existing)) {
              // 尚未初始化为数组时，创建新数组并写入对应目标
              if (_isString) {
                refs[ref] = [refValue]
                if (hasOwn(setupState, ref)) {
                  setupState[ref] = refs[ref]
                }
              } else {
                ref.value = [refValue]
                // 若存在 ref_key（rawRef.k），同步挂载到 owner.refs 上供 this.$refs 访问
                if (rawRef.k) refs[rawRef.k] = ref.value
              }
            } else if (!existing.includes(refValue)) {
              // 已是数组且未包含当前引用时，追加到数组末尾（避免重复添加）
              existing.push(refValue)
            }
          }
        } else if (_isString) {
          // 普通字符串 ref：写入 owner.refs，若 setup 返回了同名属性则同步更新 setupState
          refs[ref] = value
          if (hasOwn(setupState, ref)) {
            setupState[ref] = value
          }
        } else if (_isRef) {
          // 普通响应式 Ref 对象：直接更新 .value，若有 ref_key 则同步更新 owner.refs
          ref.value = value
          if (rawRef.k) refs[rawRef.k] = value
        } else if (__DEV__) {
          warn('Invalid template ref type:', ref, `(${typeof ref})`)
        }
      }
      if (value) {
        // #1789：非空值（挂载/更新）推迟到渲染完成后统一设置
        // 将任务 id 设为 -1 保证最高优先级（早于 mounted/updated 钩子和用户 post watcher 执行）
        ;(doSet as SchedulerJob).id = -1
        queuePostRenderEffect(doSet, parentSuspense)
      } else {
        // 空值表示卸载，必须立即同步清空，避免延迟执行时误把同一次更新中新挂载的同名 ref 覆盖成 null
        doSet()
      }
    } else if (__DEV__) {
      warn('Invalid template ref type:', ref, `(${typeof ref})`)
    }
  }
}
