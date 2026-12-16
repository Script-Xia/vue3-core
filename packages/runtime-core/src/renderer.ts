import {
  Comment,
  Fragment,
  Static,
  Text,
  type VNode,
  type VNodeArrayChildren,
  type VNodeHook,
  type VNodeProps,
  cloneIfMounted,
  createVNode,
  invokeVNodeHook,
  isSameVNodeType,
  normalizeVNode,
} from './vnode'
import {
  type ComponentInternalInstance,
  type ComponentOptions,
  type Data,
  type LifecycleHook,
  createComponentInstance,
  setupComponent,
} from './component'
import {
  filterSingleRoot,
  renderComponentRoot,
  shouldUpdateComponent,
  updateHOCHostEl,
} from './componentRenderUtils'
import {
  EMPTY_ARR,
  EMPTY_OBJ,
  NOOP,
  PatchFlags,
  ShapeFlags,
  def,
  getGlobalThis,
  invokeArrayFns,
  isArray,
  isReservedProp,
} from '@vue/shared'
import {
  type SchedulerJob,
  flushPostFlushCbs,
  flushPreFlushCbs,
  invalidateJob,
  queueJob,
  queuePostFlushCb,
} from './scheduler'
import { ReactiveEffect, pauseTracking, resetTracking } from '@vue/reactivity'
import { updateProps } from './componentProps'
import { updateSlots } from './componentSlots'
import { popWarningContext, pushWarningContext, warn } from './warning'
import { type CreateAppFunction, createAppAPI } from './apiCreateApp'
import { setRef } from './rendererTemplateRef'
import {
  type SuspenseBoundary,
  type SuspenseImpl,
  queueEffectWithSuspense,
} from './components/Suspense'
import {
  TeleportEndKey,
  type TeleportImpl,
  type TeleportVNode,
} from './components/Teleport'
import { type KeepAliveContext, isKeepAlive } from './components/KeepAlive'
import { isHmrUpdating, registerHMR, unregisterHMR } from './hmr'
import { type RootHydrateFunction, createHydrationFunctions } from './hydration'
import { invokeDirectiveHook } from './directives'
import { endMeasure, startMeasure } from './profiling'
import {
  devtoolsComponentAdded,
  devtoolsComponentRemoved,
  devtoolsComponentUpdated,
  setDevtoolsHook,
} from './devtools'
import { initFeatureFlags } from './featureFlags'
import { isAsyncWrapper } from './apiAsyncComponent'
import { isCompatEnabled } from './compat/compatConfig'
import { DeprecationTypes } from './compat/compatConfig'
import type { TransitionHooks } from './components/BaseTransition'

export interface Renderer<HostElement = RendererElement> {
  render: RootRenderFunction<HostElement>
  createApp: CreateAppFunction<HostElement>
}

export interface HydrationRenderer extends Renderer<Element | ShadowRoot> {
  hydrate: RootHydrateFunction
}

export type ElementNamespace = 'svg' | 'mathml' | undefined

export type RootRenderFunction<HostElement = RendererElement> = (
  vnode: VNode | null,
  container: HostElement,
  namespace?: ElementNamespace,
) => void

export interface RendererOptions<
  HostNode = RendererNode,
  HostElement = RendererElement,
> {
  patchProp(
    el: HostElement,
    key: string,
    prevValue: any,
    nextValue: any,
    namespace?: ElementNamespace,
    parentComponent?: ComponentInternalInstance | null,
  ): void
  insert(el: HostNode, parent: HostElement, anchor?: HostNode | null): void
  remove(el: HostNode): void
  createElement(
    type: string,
    namespace?: ElementNamespace,
    isCustomizedBuiltIn?: string,
    vnodeProps?: (VNodeProps & { [key: string]: any }) | null,
  ): HostElement
  createText(text: string): HostNode
  createComment(text: string): HostNode
  setText(node: HostNode, text: string): void
  setElementText(node: HostElement, text: string): void
  parentNode(node: HostNode): HostElement | null
  nextSibling(node: HostNode): HostNode | null
  querySelector?(selector: string): HostElement | null
  setScopeId?(el: HostElement, id: string): void
  cloneNode?(node: HostNode): HostNode
  insertStaticContent?(
    content: string,
    parent: HostElement,
    anchor: HostNode | null,
    namespace: ElementNamespace,
    start?: HostNode | null,
    end?: HostNode | null,
  ): [HostNode, HostNode]
}

// Renderer Node can technically be any object in the context of core renderer
// logic - they are never directly operated on and always passed to the node op
// functions provided via options, so the internal constraint is really just
// a generic object.
export interface RendererNode {
  [key: string | symbol]: any
}

export interface RendererElement extends RendererNode {}

// An object exposing the internals of a renderer, passed to tree-shakeable
// features so that they can be decoupled from this file. Keys are shortened
// to optimize bundle size.
export interface RendererInternals<
  HostNode = RendererNode,
  HostElement = RendererElement,
> {
  p: PatchFn
  um: UnmountFn
  r: RemoveFn
  m: MoveFn
  mt: MountComponentFn
  mc: MountChildrenFn
  pc: PatchChildrenFn
  pbc: PatchBlockChildrenFn
  n: NextFn
  o: RendererOptions<HostNode, HostElement>
}

// These functions are created inside a closure and therefore their types cannot
// be directly exported. In order to avoid maintaining function signatures in
// two places, we declare them once here and use them inside the closure.
type PatchFn = (
  n1: VNode | null, // null means this is a mount
  n2: VNode,
  container: RendererElement,
  anchor?: RendererNode | null,
  parentComponent?: ComponentInternalInstance | null,
  parentSuspense?: SuspenseBoundary | null,
  namespace?: ElementNamespace,
  slotScopeIds?: string[] | null,
  optimized?: boolean,
) => void

type MountChildrenFn = (
  children: VNodeArrayChildren,
  container: RendererElement,
  anchor: RendererNode | null,
  parentComponent: ComponentInternalInstance | null,
  parentSuspense: SuspenseBoundary | null,
  namespace: ElementNamespace,
  slotScopeIds: string[] | null,
  optimized: boolean,
  start?: number,
) => void

type PatchChildrenFn = (
  n1: VNode | null,
  n2: VNode,
  container: RendererElement,
  anchor: RendererNode | null,
  parentComponent: ComponentInternalInstance | null,
  parentSuspense: SuspenseBoundary | null,
  namespace: ElementNamespace,
  slotScopeIds: string[] | null,
  optimized: boolean,
) => void

type PatchBlockChildrenFn = (
  oldChildren: VNode[],
  newChildren: VNode[],
  fallbackContainer: RendererElement,
  parentComponent: ComponentInternalInstance | null,
  parentSuspense: SuspenseBoundary | null,
  namespace: ElementNamespace,
  slotScopeIds: string[] | null,
) => void

type MoveFn = (
  vnode: VNode,
  container: RendererElement,
  anchor: RendererNode | null,
  type: MoveType,
  parentSuspense?: SuspenseBoundary | null,
) => void

type NextFn = (vnode: VNode) => RendererNode | null

type UnmountFn = (
  vnode: VNode,
  parentComponent: ComponentInternalInstance | null,
  parentSuspense: SuspenseBoundary | null,
  doRemove?: boolean,
  optimized?: boolean,
) => void

type RemoveFn = (vnode: VNode) => void

type UnmountChildrenFn = (
  children: VNode[],
  parentComponent: ComponentInternalInstance | null,
  parentSuspense: SuspenseBoundary | null,
  doRemove?: boolean,
  optimized?: boolean,
  start?: number,
) => void

export type MountComponentFn = (
  initialVNode: VNode,
  container: RendererElement,
  anchor: RendererNode | null,
  parentComponent: ComponentInternalInstance | null,
  parentSuspense: SuspenseBoundary | null,
  namespace: ElementNamespace,
  optimized: boolean,
) => void

type ProcessTextOrCommentFn = (
  n1: VNode | null,
  n2: VNode,
  container: RendererElement,
  anchor: RendererNode | null,
) => void

export type SetupRenderEffectFn = (
  instance: ComponentInternalInstance,
  initialVNode: VNode,
  container: RendererElement,
  anchor: RendererNode | null,
  parentSuspense: SuspenseBoundary | null,
  namespace: ElementNamespace,
  optimized: boolean,
) => void

export enum MoveType {
  ENTER,
  LEAVE,
  REORDER,
}

export const queuePostRenderEffect = __FEATURE_SUSPENSE__
  ? __TEST__
    ? // vitest can't seem to handle eager circular dependency
      (fn: Function | Function[], suspense: SuspenseBoundary | null) =>
        queueEffectWithSuspense(fn, suspense)
    : queueEffectWithSuspense
  : queuePostFlushCb

/**
 * The createRenderer function accepts two generic arguments:
 * HostNode and HostElement, corresponding to Node and Element types in the
 * host environment. For example, for runtime-dom, HostNode would be the DOM
 * `Node` interface and HostElement would be the DOM `Element` interface.
 *
 * Custom renderers can pass in the platform specific types like this:
 *
 * ``` js
 * const { render, createApp } = createRenderer<Node, Element>({
 *   patchProp,
 *   ...nodeOps
 * })
 * ```
 */
export function createRenderer<
  HostNode = RendererNode,
  HostElement = RendererElement,
>(options: RendererOptions<HostNode, HostElement>) {
  return baseCreateRenderer<HostNode, HostElement>(options)
}

// 单独拆出带 SSR 水合（hydration）能力的渲染器入口：
// 仅在调用此函数时才引用 createHydrationFunctions，使纯客户端渲染（CSR）打包时能够彻底 tree-shake 掉水合逻辑
export function createHydrationRenderer(
  options: RendererOptions<Node, Element>,
) {
  return baseCreateRenderer(options, createHydrationFunctions)
}

/**
 * 为什么要在 createRenderer / createHydrationRenderer 之下抽一层 baseCreateRenderer？
 * 1. 支持 Tree-shaking：hydration.ts 体积较大，将 createHydrationFns 设计为可选注入参数，
 *    纯 CSR 场景只走 createRenderer 时不会引用水合代码，打包工具可将其完全剔除。
 * 2. 复用核心渲染实现：普通渲染与 SSR 水合渲染共用 2000+ 行 patch / diff / 组件更新逻辑，避免重复维护。
 * 3. 封装内部细节与精准类型约束：对外隐藏内部参数 createHydrationFns，并通过下方 TS 重载区分
 *    跨平台自定义渲染器（Renderer<HostElement>）与 DOM 水合渲染器（HydrationRenderer）的返回类型。
 */

// 重载 1：普通渲染器（无水合）
function baseCreateRenderer<
  HostNode = RendererNode,
  HostElement = RendererElement,
>(options: RendererOptions<HostNode, HostElement>): Renderer<HostElement>

// 重载 2：SSR 水合渲染器
function baseCreateRenderer(
  options: RendererOptions<Node, Element>,
  createHydrationFns: typeof createHydrationFunctions,
): HydrationRenderer

// 创建渲染器的核心实现
function baseCreateRenderer(
  options: RendererOptions,
  createHydrationFns?: typeof createHydrationFunctions,
): any {
  // compile-time feature flags check
  if (__ESM_BUNDLER__ && !__TEST__) {
    initFeatureFlags()
  }

  const target = getGlobalThis()
  target.__VUE__ = true
  if (__DEV__ || __FEATURE_PROD_DEVTOOLS__) {
    setDevtoolsHook(target.__VUE_DEVTOOLS_GLOBAL_HOOK__, target)
  }

  // 从options中取出各种操作, 并且命名为hostXxx
  const {
    insert: hostInsert,
    remove: hostRemove,
    patchProp: hostPatchProp,
    createElement: hostCreateElement,
    createText: hostCreateText,
    createComment: hostCreateComment,
    setText: hostSetText,
    setElementText: hostSetElementText,
    parentNode: hostParentNode,
    nextSibling: hostNextSibling,
    setScopeId: hostSetScopeId = NOOP,
    insertStaticContent: hostInsertStaticContent,
  } = options

  // Note: functions inside this closure should use `const xxx = () => {}`
  // style in order to prevent being inlined by minifiers.
  const patch: PatchFn = (
    n1, // n1旧节点
    n2, // n2新节点
    container, // 容器
    anchor = null, // 锚点, 确定插入的位置
    parentComponent = null, // 父组件的实例
    parentSuspense = null,
    namespace = undefined,
    slotScopeIds = null,
    optimized = __DEV__ && isHmrUpdating ? false : !!n2.dynamicChildren,
  ) => {
    // 没有变化直接返回
    if (n1 === n2) {
      return
    }
    // patching & not same type, unmount old tree
    // 旧节点存在, 并且挂载过程中如果不是同一种类型, 那么直接卸载oldtree
    if (n1 && !isSameVNodeType(n1, n2)) {
      anchor = getNextHostNode(n1)
      unmount(n1, parentComponent, parentSuspense, true)
      n1 = null
    }
    // 不能进行优化的节点
    if (n2.patchFlag === PatchFlags.BAIL) {
      optimized = false
      n2.dynamicChildren = null
    }

    // 通过switch判断类型来进行不同的处理
    const { type, ref, shapeFlag } = n2
    switch (type) {
      case Text: // 处理文本节点
        processText(n1, n2, container, anchor)
        break
      case Comment: // 处理注释
        processCommentNode(n1, n2, container, anchor)
        break
      case Static: // 处理静态节点(做性能优化)
        if (n1 == null) {
          mountStaticNode(n2, container, anchor, namespace)
        } else if (__DEV__) {
          patchStaticNode(n1, n2, container, namespace)
        }
        break
      case Fragment: // fragment(新增的, 组件没有根节点就是fragment节点)
        processFragment(
          n1,
          n2,
          container,
          anchor,
          parentComponent,
          parentSuspense,
          namespace,
          slotScopeIds,
          optimized,
        )
        break
      default:
        if (shapeFlag & ShapeFlags.ELEMENT) {
          // 处理元素节点
          processElement(
            n1,
            n2,
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
          )
        } else if (shapeFlag & ShapeFlags.COMPONENT) {
          // 处理组件
          processComponent(
            n1,
            n2,
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
          )
        } else if (shapeFlag & ShapeFlags.TELEPORT) {
          // 处理teleport
          ;(type as typeof TeleportImpl).process(
            n1 as TeleportVNode,
            n2 as TeleportVNode,
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
            internals,
          )
        } else if (__FEATURE_SUSPENSE__ && shapeFlag & ShapeFlags.SUSPENSE) {
          // 处理suspense
          ;(type as typeof SuspenseImpl).process(
            n1,
            n2,
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
            internals,
          )
        } else if (__DEV__) {
          warn('Invalid VNode type:', type, `(${typeof type})`)
        }
    }

    // set ref
    if (ref != null && parentComponent) {
      // 如果节点有ref, 那么需要设置ref
      setRef(ref, n1 && n1.ref, parentSuspense, n2 || n1, !n2)
    }
  }

  const processText: ProcessTextOrCommentFn = (n1, n2, container, anchor) => {
    if (n1 == null) {
      hostInsert(
        (n2.el = hostCreateText(n2.children as string)),
        container,
        anchor,
      )
    } else {
      const el = (n2.el = n1.el!)
      if (n2.children !== n1.children) {
        hostSetText(el, n2.children as string)
      }
    }
  }

  const processCommentNode: ProcessTextOrCommentFn = (
    n1,
    n2,
    container,
    anchor,
  ) => {
    if (n1 == null) {
      hostInsert(
        (n2.el = hostCreateComment((n2.children as string) || '')),
        container,
        anchor,
      )
    } else {
      // there's no support for dynamic comments
      n2.el = n1.el
    }
  }

  const mountStaticNode = (
    n2: VNode,
    container: RendererElement,
    anchor: RendererNode | null,
    namespace: ElementNamespace,
  ) => {
    // static nodes are only present when used with compiler-dom/runtime-dom
    // which guarantees presence of hostInsertStaticContent.
    ;[n2.el, n2.anchor] = hostInsertStaticContent!(
      n2.children as string,
      container,
      anchor,
      namespace,
      n2.el,
      n2.anchor,
    )
  }

  /**
   * Dev / HMR only
   */
  const patchStaticNode = (
    n1: VNode,
    n2: VNode,
    container: RendererElement,
    namespace: ElementNamespace,
  ) => {
    // static nodes are only patched during dev for HMR
    if (n2.children !== n1.children) {
      const anchor = hostNextSibling(n1.anchor!)
      // remove existing
      removeStaticNode(n1)
      // insert new
      ;[n2.el, n2.anchor] = hostInsertStaticContent!(
        n2.children as string,
        container,
        anchor,
        namespace,
      )
    } else {
      n2.el = n1.el
      n2.anchor = n1.anchor
    }
  }

  const moveStaticNode = (
    { el, anchor }: VNode,
    container: RendererElement,
    nextSibling: RendererNode | null,
  ) => {
    let next
    while (el && el !== anchor) {
      next = hostNextSibling(el)
      hostInsert(el, container, nextSibling)
      el = next
    }
    hostInsert(anchor!, container, nextSibling)
  }

  const removeStaticNode = ({ el, anchor }: VNode) => {
    let next
    while (el && el !== anchor) {
      next = hostNextSibling(el)
      hostRemove(el)
      el = next
    }
    hostRemove(anchor!)
  }

  const processElement = (
    n1: VNode | null,
    n2: VNode,
    container: RendererElement,
    anchor: RendererNode | null,
    parentComponent: ComponentInternalInstance | null,
    parentSuspense: SuspenseBoundary | null,
    namespace: ElementNamespace,
    slotScopeIds: string[] | null,
    optimized: boolean,
  ) => {
    if (n2.type === 'svg') {
      namespace = 'svg'
    } else if (n2.type === 'math') {
      namespace = 'mathml'
    }
    // 旧节点为null, 那么是挂载操作
    if (n1 == null) {
      mountElement(
        n2,
        container,
        anchor,
        parentComponent,
        parentSuspense,
        namespace,
        slotScopeIds,
        optimized,
      )
    } else {
      // 旧节点不是null, 那么是更新操作
      patchElement(
        n1,
        n2,
        parentComponent,
        parentSuspense,
        namespace,
        slotScopeIds,
        optimized,
      )
    }
  }

  const mountElement = (
    vnode: VNode,
    container: RendererElement,
    anchor: RendererNode | null,
    parentComponent: ComponentInternalInstance | null,
    parentSuspense: SuspenseBoundary | null,
    namespace: ElementNamespace,
    slotScopeIds: string[] | null,
    optimized: boolean,
  ) => {
    let el: RendererElement
    let vnodeHook: VNodeHook | undefined | null
    const { props, shapeFlag, transition, dirs } = vnode

    // 创建元素, 新建元素会存储在el和node.el中
    el = vnode.el = hostCreateElement(
      vnode.type as string,
      namespace,
      props && props.is,
      props,
    )

    // mount children first, since some props may rely on child content
    // being already rendered, e.g. `<select value>`

    if (shapeFlag & ShapeFlags.TEXT_CHILDREN) {
      // 如果子节点是文本类型, 那么直接设置文本即可
      hostSetElementText(el, vnode.children as string)
    } else if (shapeFlag & ShapeFlags.ARRAY_CHILDREN) {
      // 如果是数组(多个子节点), 那么就调用mountChildren
      mountChildren(
        vnode.children as VNodeArrayChildren,
        el,
        null,
        parentComponent,
        parentSuspense,
        resolveChildrenNamespace(vnode, namespace),
        slotScopeIds,
        optimized,
      )
    }
    // 处理指令: created
    if (dirs) {
      invokeDirectiveHook(vnode, null, parentComponent, 'created')
    }
    // scopeId 处理scopeId
    setScopeId(el, vnode, vnode.scopeId, slotScopeIds, parentComponent)
    // props
    // 如果有属性, 那么处理属性hostPatchProp
    if (props) {
      for (const key in props) {
        if (key !== 'value' && !isReservedProp(key)) {
          hostPatchProp(el, key, null, props[key], namespace, parentComponent)
        }
      }
      /**
       * Special case for setting value on DOM elements:
       * - it can be order-sensitive (e.g. should be set *after* min/max, #2325, #4024)
       * - it needs to be forced (#1471)
       * #2353 proposes adding another renderer option to configure this, but
       * the properties affects are so finite it is worth special casing it
       * here to reduce the complexity. (Special casing it also should not
       * affect non-DOM renderers)
       */
      if ('value' in props) {
        hostPatchProp(el, 'value', null, props.value, namespace)
      }
      if ((vnodeHook = props.onVnodeBeforeMount)) {
        invokeVNodeHook(vnodeHook, parentComponent, vnode)
      }
    }

    if (__DEV__ || __FEATURE_PROD_DEVTOOLS__) {
      def(el, '__vnode', vnode, true)
      def(el, '__vueParentComponent', parentComponent, true)
    }
    // 处理指令: beforeMount
    if (dirs) {
      invokeDirectiveHook(vnode, null, parentComponent, 'beforeMount')
    }
    // #1583 For inside suspense + suspense not resolved case, enter hook should call when suspense resolved
    // #1689 For inside suspense + suspense resolved case, just call it
    const needCallTransitionHooks = needTransition(parentSuspense, transition)
    if (needCallTransitionHooks) {
      transition!.beforeEnter(el)
    }
    // 挂载当前元素
    hostInsert(el, container, anchor)
    if (
      (vnodeHook = props && props.onVnodeMounted) ||
      needCallTransitionHooks ||
      dirs
    ) {
      // 添加一个调度任务: 后渲染的effect
      queuePostRenderEffect(() => {
        vnodeHook && invokeVNodeHook(vnodeHook, parentComponent, vnode)
        needCallTransitionHooks && transition!.enter(el)
        dirs && invokeDirectiveHook(vnode, null, parentComponent, 'mounted')
      }, parentSuspense)
    }
  }

  const setScopeId = (
    el: RendererElement,
    vnode: VNode,
    scopeId: string | null,
    slotScopeIds: string[] | null,
    parentComponent: ComponentInternalInstance | null,
  ) => {
    if (scopeId) {
      hostSetScopeId(el, scopeId)
    }
    if (slotScopeIds) {
      for (let i = 0; i < slotScopeIds.length; i++) {
        hostSetScopeId(el, slotScopeIds[i])
      }
    }
    if (parentComponent) {
      let subTree = parentComponent.subTree
      if (
        __DEV__ &&
        subTree.patchFlag > 0 &&
        subTree.patchFlag & PatchFlags.DEV_ROOT_FRAGMENT
      ) {
        subTree =
          filterSingleRoot(subTree.children as VNodeArrayChildren) || subTree
      }
      if (vnode === subTree) {
        const parentVNode = parentComponent.vnode
        setScopeId(
          el,
          parentVNode,
          parentVNode.scopeId,
          parentVNode.slotScopeIds,
          parentComponent.parent,
        )
      }
    }
  }

  const mountChildren: MountChildrenFn = (
    children,
    container,
    anchor,
    parentComponent,
    parentSuspense,
    namespace: ElementNamespace,
    slotScopeIds,
    optimized,
    start = 0,
  ) => {
    // 遍历children中每一个元素
    for (let i = start; i < children.length; i++) {
      const child = (children[i] = optimized
        ? cloneIfMounted(children[i] as VNode)
        : normalizeVNode(children[i]))
      // 调用path来进行挂载
      patch(
        null,
        child,
        container,
        anchor,
        parentComponent,
        parentSuspense,
        namespace,
        slotScopeIds,
        optimized,
      )
    }
  }

  const patchElement = (
    n1: VNode,
    n2: VNode,
    parentComponent: ComponentInternalInstance | null,
    parentSuspense: SuspenseBoundary | null,
    namespace: ElementNamespace,
    slotScopeIds: string[] | null,
    optimized: boolean,
  ) => {
    // 旧节点复制给n2.el和el, 这是因为初次创建时, 并没有实际的DOM元素关联
    // 这个操作就是在重用n1的el, 不需要创建一个新的
    const el = (n2.el = n1.el!)
    if (__DEV__ || __FEATURE_PROD_DEVTOOLS__) {
      el.__vnode = n2
    }
    // 取出新节点的patchFlag/dynamicChildren/dirs
    let { patchFlag, dynamicChildren, dirs } = n2
    // #1426 take the old vnode's patch flag into account since user may clone a
    // compiler-generated vnode, which de-opts to FULL_PROPS
    patchFlag |= n1.patchFlag & PatchFlags.FULL_PROPS
    // 获取旧pros和新的props
    const oldProps = n1.props || EMPTY_OBJ
    const newProps = n2.props || EMPTY_OBJ
    let vnodeHook: VNodeHook | undefined | null

    // disable recurse in beforeUpdate hooks
    parentComponent && toggleRecurse(parentComponent, false)
    // 触发虚拟节点的hook
    if ((vnodeHook = newProps.onVnodeBeforeUpdate)) {
      invokeVNodeHook(vnodeHook, parentComponent, n2, n1)
    }
    // 如果有指令, 那么调用hook
    if (dirs) {
      invokeDirectiveHook(n2, n1, parentComponent, 'beforeUpdate')
    }
    parentComponent && toggleRecurse(parentComponent, true)

    if (__DEV__ && isHmrUpdating) {
      // HMR updated, force full diff
      patchFlag = 0
      optimized = false
      dynamicChildren = null
    }

    // #9135 innerHTML / textContent unset needs to happen before possible
    // new children mount
    // 如果旧节点有innerHTML/textContent, 新节点没有, 那么清空
    if (
      (oldProps.innerHTML && newProps.innerHTML == null) ||
      (oldProps.textContent && newProps.textContent == null)
    ) {
      hostSetElementText(el, '')
    }
    // 有dynamicChildren, 那么使用patchBlockChildren来更新(优化)
    if (dynamicChildren) {
      patchBlockChildren(
        n1.dynamicChildren!,
        dynamicChildren,
        el,
        parentComponent,
        parentSuspense,
        resolveChildrenNamespace(n2, namespace),
        slotScopeIds,
      )
      if (__DEV__) {
        // necessary for HMR
        traverseStaticChildren(n1, n2)
      }
    } else if (!optimized) {
      // 没有优化, 那么full diff
      // full diff
      patchChildren(
        n1,
        n2,
        el,
        null,
        parentComponent,
        parentSuspense,
        resolveChildrenNamespace(n2, namespace),
        slotScopeIds,
        false,
      )
    }
    // 属性的更新
    if (patchFlag > 0) {
      // the presence of a patchFlag means this element's render code was
      // generated by the compiler and can take the fast path.
      // in this path old node and new node are guaranteed to have the same shape
      // (i.e. at the exact same position in the source template)
      if (patchFlag & PatchFlags.FULL_PROPS) {
        // element props contain dynamic keys, full diff needed
        patchProps(el, oldProps, newProps, parentComponent, namespace)
      } else {
        // class: class的修改
        // this flag is matched when the element has dynamic class bindings.
        if (patchFlag & PatchFlags.CLASS) {
          if (oldProps.class !== newProps.class) {
            hostPatchProp(el, 'class', null, newProps.class, namespace)
          }
        }

        // style: 样式的修改
        // this flag is matched when the element has dynamic style bindings
        if (patchFlag & PatchFlags.STYLE) {
          hostPatchProp(el, 'style', oldProps.style, newProps.style, namespace)
        }

        // props: props的修改
        // This flag is matched when the element has dynamic prop/attr bindings
        // other than class and style. The keys of dynamic prop/attrs are saved for
        // faster iteration.
        // Note dynamic keys like :[foo]="bar" will cause this optimization to
        // bail out and go through a full diff because we need to unset the old key
        if (patchFlag & PatchFlags.PROPS) {
          // if the flag is present then dynamicProps must be non-null
          const propsToUpdate = n2.dynamicProps!
          for (let i = 0; i < propsToUpdate.length; i++) {
            const key = propsToUpdate[i]
            const prev = oldProps[key]
            const next = newProps[key]
            // #1471 force patch value
            if (next !== prev || key === 'value') {
              hostPatchProp(el, key, prev, next, namespace, parentComponent)
            }
          }
        }
      }

      // text: 文本的修改
      // This flag is matched when the element has only dynamic text children.
      if (patchFlag & PatchFlags.TEXT) {
        if (n1.children !== n2.children) {
          hostSetElementText(el, n2.children as string)
        }
      }
    } else if (!optimized && dynamicChildren == null) {
      // unoptimized, full diff: 如果没有patchFlag, 那么就是进行全量对比
      patchProps(el, oldProps, newProps, parentComponent, namespace)
    }

    if ((vnodeHook = newProps.onVnodeUpdated) || dirs) {
      queuePostRenderEffect(() => {
        vnodeHook && invokeVNodeHook(vnodeHook, parentComponent, n2, n1)
        dirs && invokeDirectiveHook(n2, n1, parentComponent, 'updated')
      }, parentSuspense)
    }
  }

  // The fast path for blocks.
  const patchBlockChildren: PatchBlockChildrenFn = (
    oldChildren,
    newChildren,
    fallbackContainer,
    parentComponent,
    parentSuspense,
    namespace: ElementNamespace,
    slotScopeIds,
  ) => {
    for (let i = 0; i < newChildren.length; i++) {
      const oldVNode = oldChildren[i]
      const newVNode = newChildren[i]
      // 确定本次 patch 使用的容器（父元素）：
      // 因为 dynamicChildren 是扁平收集的后代动态节点，其真实父节点不一定是当前的 block 根元素（fallbackContainer）
      const container =
        // 先确保 oldVNode.el 存在（如 Suspense 中异步 setup() 出错的组件可能没有已挂载的 DOM 元素）
        oldVNode.el &&
        // 1. 如果是 Fragment，需要提供其真实的父节点，以便移动或更新其子节点
        (oldVNode.type === Fragment ||
          // 2. 如果新旧节点类型不同，需要执行替换（卸载旧节点并挂载新节点），必须有正确的父容器
          !isSameVNodeType(oldVNode, newVNode) ||
          // 3. 如果是组件或 Teleport，内部渲染结果可能是任意节点（如多根节点/根节点替换），也需要真实父容器
          oldVNode.shapeFlag & (ShapeFlags.COMPONENT | ShapeFlags.TELEPORT))
          ? // 满足以上任一条件时，向上查找 oldVNode.el 真正的父节点
            hostParentNode(oldVNode.el)!
          : // 其他情况（如同类型普通元素就地更新）实际上用不到父容器，
            // 直接传入 fallbackContainer（block 根元素）以避免一次额外的 DOM parentNode 查询
            fallbackContainer
      patch(
        oldVNode,
        newVNode,
        container,
        null,
        parentComponent,
        parentSuspense,
        namespace,
        slotScopeIds,
        true,
      )
    }
  }

  const patchProps = (
    el: RendererElement,
    oldProps: Data,
    newProps: Data,
    parentComponent: ComponentInternalInstance | null,
    namespace: ElementNamespace,
  ) => {
    if (oldProps !== newProps) {
      if (oldProps !== EMPTY_OBJ) {
        for (const key in oldProps) {
          if (!isReservedProp(key) && !(key in newProps)) {
            hostPatchProp(
              el,
              key,
              oldProps[key],
              null,
              namespace,
              parentComponent,
            )
          }
        }
      }
      for (const key in newProps) {
        // empty string is not valid prop
        if (isReservedProp(key)) continue
        const next = newProps[key]
        const prev = oldProps[key]
        // defer patching value
        if (next !== prev && key !== 'value') {
          hostPatchProp(el, key, prev, next, namespace, parentComponent)
        }
      }
      if ('value' in newProps) {
        hostPatchProp(el, 'value', oldProps.value, newProps.value, namespace)
      }
    }
  }

  /**
   * 处理 Fragment 节点的首次挂载与更新（常见于多根节点模板、v-for 列表、插槽或数组子节点）。
   */
  const processFragment = (
    n1: VNode | null,
    n2: VNode,
    container: RendererElement,
    anchor: RendererNode | null,
    parentComponent: ComponentInternalInstance | null,
    parentSuspense: SuspenseBoundary | null,
    namespace: ElementNamespace,
    slotScopeIds: string[] | null,
    optimized: boolean,
  ) => {
    // Fragment 本身没有真实包裹节点，通过两个空文本节点作为起止锚点（n2.el / n2.anchor）划定边界：
    // 首次挂载时创建，更新时直接复用 n1 的锚点；后续子节点挂载/Diff、查找下一个兄弟节点、整体移动和卸载都依赖这两个锚点定位范围
    const fragmentStartAnchor = (n2.el = n1 ? n1.el : hostCreateText(''))!
    const fragmentEndAnchor = (n2.anchor = n1 ? n1.anchor : hostCreateText(''))!

    let { patchFlag, dynamicChildren, slotScopeIds: fragmentSlotScopeIds } = n2

    // 开发模式下若正在 HMR 热更新，或是带注释的开发期根 Fragment（#5523 可能继承指令），
    // 清空优化标记并强制走全量 diff
    if (
      __DEV__ &&
      (isHmrUpdating || patchFlag & PatchFlags.DEV_ROOT_FRAGMENT)
    ) {
      patchFlag = 0
      optimized = false
      dynamicChildren = null
    }

    // 若当前是带有 :slotted 样式作用域 ID 的插槽 Fragment，将 ID 合并后继续向下透传给子节点
    if (fragmentSlotScopeIds) {
      slotScopeIds = slotScopeIds
        ? slotScopeIds.concat(fragmentSlotScopeIds)
        : fragmentSlotScopeIds
    }

    if (n1 == null) {
      // ==================== 首次挂载 ====================
      // 先在容器的 anchor 之前依次插入起始锚点与结束锚点
      hostInsert(fragmentStartAnchor, container, anchor)
      hostInsert(fragmentEndAnchor, container, anchor)
      // Fragment 的子节点必为数组（编译生成或由数组隐式转换而来），全部挂载到结束锚点之前
      mountChildren(
        // #10007：像 `<></>` 这类空 Fragment 编译后可能没有 children，兜底为空数组
        (n2.children || []) as VNodeArrayChildren,
        container,
        fragmentEndAnchor,
        parentComponent,
        parentSuspense,
        namespace,
        slotScopeIds,
        optimized,
      )
    } else {
      // ==================== 更新（Patch） ====================
      if (
        patchFlag > 0 &&
        patchFlag & PatchFlags.STABLE_FRAGMENT &&
        dynamicChildren &&
        // #2715：旧 Fragment 可能是 renderSlot() 返回无有效子节点时降级（BAIL）产生的，需确保 n1.dynamicChildren 也存在
        n1.dynamicChildren
      ) {
        // 稳定 Fragment（如多根节点模板、<template v-for> 单项、常量 v-for）：
        // 子节点数量与顺序不会变化，直接走 Block 快路径靶向更新 dynamicChildren
        patchBlockChildren(
          n1.dynamicChildren,
          dynamicChildren,
          container,
          parentComponent,
          parentSuspense,
          namespace,
          slotScopeIds,
        )
        if (__DEV__) {
          // 开发模式需深度同步静态子节点的 el，供 HMR 使用
          traverseStaticChildren(n1, n2)
        } else if (
          // #2080：带 key 的稳定 Fragment（如 <template v-for :key>）可能会被移动，需确保根级静态子节点继承 el
          // #2134：组件根节点（subTree）也可能随组件一起移动，同样需要浅层继承根级子节点的 el
          n2.key != null ||
          (parentComponent && n2 === parentComponent.subTree)
        ) {
          traverseStaticChildren(n1, n2, true /* shallow */)
        }
      } else {
        // 非稳定 Fragment：包括 v-for 生成的 KEYED_FRAGMENT / UNKEYED_FRAGMENT，或手写 Fragment
        // （v-for 的每个列表项本身是独立 Block，因此外层 Fragment 需走 patchChildren 做列表 diff）
        patchChildren(
          n1,
          n2,
          container,
          fragmentEndAnchor,
          parentComponent,
          parentSuspense,
          namespace,
          slotScopeIds,
          optimized,
        )
      }
    }
  }

  const processComponent = (
    n1: VNode | null,
    n2: VNode,
    container: RendererElement,
    anchor: RendererNode | null,
    parentComponent: ComponentInternalInstance | null,
    parentSuspense: SuspenseBoundary | null,
    namespace: ElementNamespace,
    slotScopeIds: string[] | null,
    optimized: boolean,
  ) => {
    n2.slotScopeIds = slotScopeIds
    if (n1 == null) {
      if (n2.shapeFlag & ShapeFlags.COMPONENT_KEPT_ALIVE) {
        ;(parentComponent!.ctx as KeepAliveContext).activate(
          n2,
          container,
          anchor,
          namespace,
          optimized,
        )
      } else {
        mountComponent(
          n2,
          container,
          anchor,
          parentComponent,
          parentSuspense,
          namespace,
          optimized,
        )
      }
    } else {
      updateComponent(n1, n2, optimized)
    }
  }

  const mountComponent: MountComponentFn = (
    initialVNode,
    container,
    anchor,
    parentComponent,
    parentSuspense,
    namespace: ElementNamespace,
    optimized,
  ) => {
    // 2.x compat may pre-create the component instance before actually
    // mounting
    // 兼容Vue2
    const compatMountInstance =
      __COMPAT__ && initialVNode.isCompatRoot && initialVNode.component
    // 创建ComponentInstance实例
    const instance: ComponentInternalInstance =
      compatMountInstance ||
      (initialVNode.component = createComponentInstance(
        initialVNode,
        parentComponent,
        parentSuspense,
      ))

    if (__DEV__ && instance.type.__hmrId) {
      registerHMR(instance)
    }

    if (__DEV__) {
      pushWarningContext(initialVNode)
      startMeasure(instance, `mount`)
    }

    // inject renderer internals for keepAlive
    // 如果当前组件是 KeepAlive，将渲染器的内部函数（internals）注入到组件的上下文中
    // 针对keep-alive的单独处理, 后续再说
    if (isKeepAlive(initialVNode)) {
      ;(instance.ctx as KeepAliveContext).renderer = internals
    }

    // resolve props and slots for setup context
    if (!(__COMPAT__ && compatMountInstance)) {
      if (__DEV__) {
        startMeasure(instance, `init`)
      }
      // 重要: 处理props解析/setup函数执行/slots插槽处理/编译模板得到render函数
      setupComponent(instance, false, optimized)
      if (__DEV__) {
        endMeasure(instance, `init`)
      }
    }

    // setup() is async. This component relies on async logic to be resolved
    // before proceeding
    if (__FEATURE_SUSPENSE__ && instance.asyncDep) {
      parentSuspense &&
        parentSuspense.registerDep(instance, setupRenderEffect, optimized)

      // Give it a placeholder if this is not hydration
      // TODO handle self-defined fallback
      if (!initialVNode.el) {
        const placeholder = (instance.subTree = createVNode(Comment))
        processCommentNode(null, placeholder, container!, anchor)
      }
    } else {
      setupRenderEffect(
        instance,
        initialVNode,
        container,
        anchor,
        parentSuspense,
        namespace,
        optimized,
      )
    }

    if (__DEV__) {
      popWarningContext()
      endMeasure(instance, `mount`)
    }
  }

  const updateComponent = (n1: VNode, n2: VNode, optimized: boolean) => {
    const instance = (n2.component = n1.component)!
    if (shouldUpdateComponent(n1, n2, optimized)) {
      // 异步 setup() 尚未 resolve 时父组件就触发了更新：
      // 此时 setupRenderEffect 还未执行（instance.effect / instance.update 未初始化），不能调用 instance.update()
      if (
        __FEATURE_SUSPENSE__ &&
        instance.asyncDep &&
        !instance.asyncResolved
      ) {
        // 仅同步最新的 vnode、props 和 slots（并刷新 pre-watcher），等异步依赖 resolve 后再由 Suspense 触发首次渲染
        if (__DEV__) {
          pushWarningContext(n2)
        }
        updateComponentPreRender(instance, n2, optimized)
        if (__DEV__) {
          popWarningContext()
        }
        return
      } else {
        // normal update
        instance.next = n2
        // in case the child component is also queued, remove it to avoid
        // double updating the same child component in the same flush.
        // 更新组件, 那么就把组件的更新任务从队列中删除
        invalidateJob(instance.update)
        // instance.update is the reactive effect.
        instance.effect.dirty = true
        instance.update()
      }
    } else {
      // no update needed. just copy over properties
      n2.el = n1.el
      instance.vnode = n2
    }
  }

  /**
   * 为组件创建并启动响应式渲染副作用（Render Effect），是连接「响应式系统」与「渲染/Patch 系统」的核心桥梁。
   *
   * 整体工作机制：
   * 1. 定义 `componentUpdateFn`：统一处理组件的「首次挂载（!instance.isMounted）」与「后续更新（isMounted）」，
   *    内部执行生命周期钩子、调用 `renderComponentRoot` 生成子树 VNode，再通过 `patch` 同步到真实 DOM。
   * 2. 用 `ReactiveEffect` 包装 `componentUpdateFn`：
   *    - 执行渲染函数时自动收集模板/render 中读取到的响应式依赖；
   *    - 依赖变化时不直接同步重渲染，而是通过 scheduler `() => queueJob(update)` 推入异步微任务队列批量去重更新。
   * 3. 创建调度任务 `instance.update` 并立即执行一次 `update()`，触发组件的首次挂载。
   */
  const setupRenderEffect: SetupRenderEffectFn = (
    instance,
    initialVNode,
    container,
    anchor,
    parentSuspense,
    namespace: ElementNamespace,
    optimized,
  ) => {
    // 组件渲染与更新的核心执行函数，会被包装进 ReactiveEffect 中反复触发
    const componentUpdateFn = () => {
      if (!instance.isMounted) {
        // ==================== 分支一：首次挂载（Mount / Hydrate） ====================
        let vnodeHook: VNodeHook | null | undefined
        const { el, props } = initialVNode
        const { bm, m, parent } = instance
        const isAsyncWrapperVNode = isAsyncWrapper(initialVNode)

        // 在前置钩子执行期间关闭递归触发，防止在 beforeMount 中修改响应式状态时重复调度当前组件更新
        toggleRecurse(instance, false)
        // beforeMount 钩子函数调用
        if (bm) {
          invokeArrayFns(bm)
        }
        // onVnodeBeforeMount 钩子函数调用
        if (
          !isAsyncWrapperVNode &&
          (vnodeHook = props && props.onVnodeBeforeMount)
        ) {
          invokeVNodeHook(vnodeHook, parent, initialVNode)
        }
        if (
          __COMPAT__ &&
          isCompatEnabled(DeprecationTypes.INSTANCE_EVENT_HOOKS, instance)
        ) {
          instance.emit('hook:beforeMount')
        }
        toggleRecurse(instance, true)

        if (el && hydrateNode) {
          // vnode 已经采用宿主节点 - 执行 hydrate 过程而不是 mount。
          const hydrateSubTree = () => {
            if (__DEV__) {
              startMeasure(instance, `render`)
            }
            instance.subTree = renderComponentRoot(instance)
            if (__DEV__) {
              endMeasure(instance, `render`)
            }
            if (__DEV__) {
              startMeasure(instance, `hydrate`)
            }
            hydrateNode!(
              el as Node,
              instance.subTree,
              instance,
              parentSuspense,
              null,
            )
            if (__DEV__) {
              endMeasure(instance, `hydrate`)
            }
          }

          if (isAsyncWrapperVNode) {
            // 处理异步组件的 hydrate
            ;(initialVNode.type as ComponentOptions).__asyncLoader!().then(
              // 注意: 我们将 render 调用放入了异步回调中,
              // 这意味着它不会追踪依赖关系 - 但这没关系,
              // 因为服务器渲染的异步包装器已经处于已解析状态,
              // 且它永远不需要改变。
              () => !instance.isUnmounted && hydrateSubTree(),
            )
          } else {
            hydrateSubTree()
          }
        } else {
          // 客户端常规挂载：执行组件 render 函数生成子树 VNode，同时在此过程中完成响应式依赖收集
          if (__DEV__) {
            startMeasure(instance, `render`)
          }
          const subTree = (instance.subTree = renderComponentRoot(instance))
          if (__DEV__) {
            endMeasure(instance, `render`)
          }
          if (__DEV__) {
            startMeasure(instance, `patch`)
          }
          // 旧子树传 null，递归创建真实 DOM 并挂载到 container 的 anchor 之前
          // 挂载过程是同步深度优先递归的
          patch(
            null,
            subTree,
            container,
            anchor,
            instance,
            parentSuspense,
            namespace,
          )
          if (__DEV__) {
            endMeasure(instance, `patch`)
          }
          // 将组件根 VNode 的 el 指向子树根节点对应的真实 DOM，便于后续更新/卸载时定位
          initialVNode.el = subTree.el
        }
        // mounted 钩子函数调用：通过 queuePostRenderEffect 推入后置队列，确保子组件及 DOM 全部挂载完成后按由内向外顺序触发（Suspense 下会等待异步依赖解决）
        if (m) {
          queuePostRenderEffect(m, parentSuspense)
        }
        // onVnodeMounted 钩子函数调用
        if (
          !isAsyncWrapperVNode &&
          (vnodeHook = props && props.onVnodeMounted)
        ) {
          const scopedInitialVNode = initialVNode
          queuePostRenderEffect(
            () => invokeVNodeHook(vnodeHook!, parent, scopedInitialVNode),
            parentSuspense,
          )
        }
        if (
          __COMPAT__ &&
          isCompatEnabled(DeprecationTypes.INSTANCE_EVENT_HOOKS, instance)
        ) {
          queuePostRenderEffect(
            () => instance.emit('hook:mounted'),
            parentSuspense,
          )
        }

        // 处理 keep-alive 根组件的 activated 钩子
        // activated 钩子必须在首次渲染后访问，因为钩子可能由子 keep-alive 注入
        if (
          initialVNode.shapeFlag & ShapeFlags.COMPONENT_SHOULD_KEEP_ALIVE ||
          (parent &&
            isAsyncWrapper(parent.vnode) &&
            parent.vnode.shapeFlag & ShapeFlags.COMPONENT_SHOULD_KEEP_ALIVE)
        ) {
          instance.a && queuePostRenderEffect(instance.a, parentSuspense)
          if (
            __COMPAT__ &&
            isCompatEnabled(DeprecationTypes.INSTANCE_EVENT_HOOKS, instance)
          ) {
            queuePostRenderEffect(
              () => instance.emit('hook:activated'),
              parentSuspense,
            )
          }
        }
        // 标记组件已完成首次挂载，后续再次执行 componentUpdateFn 将进入更新分支
        instance.isMounted = true

        if (__DEV__ || __FEATURE_PROD_DEVTOOLS__) {
          devtoolsComponentAdded(instance)
        }

        // 释放闭包对 initialVNode / container / anchor 的引用防止内存泄漏
        // （componentUpdateFn 会一直被 instance.effect 持有直到组件卸载，后续更新不再需要这几个初始引用）
        initialVNode = container = anchor = null as any
      } else {
        // ==================== 分支二：组件更新（Update） ====================
        // 触发更新有两种来源：
        // 1. 组件自身响应式数据变化：next 为 null
        // 2. 父组件重渲染驱动子组件更新（updateComponent 设置了 instance.next）：next 为新的组件 VNode
        let { next, bu, u, parent, vnode } = instance

        if (__FEATURE_SUSPENSE__) {
          const nonHydratedAsyncRoot = locateNonHydratedAsyncRoot(instance)
          // 我们尝试在 hydration 之前更新某些异步组件
          // 这会导致崩溃，因为我们还不知道根节点
          if (nonHydratedAsyncRoot) {
            // 仅同步属性，并中止其余操作
            if (next) {
              next.el = vnode.el
              updateComponentPreRender(instance, next, optimized)
            }
            // 一旦依赖关系解决，继续剩下的操作
            nonHydratedAsyncRoot.asyncDep!.then(() => {
              // 在这段时间内实例可能会被销毁
              if (!instance.isUnmounted) {
                componentUpdateFn()
              }
            })
            return
          }
        }

        // 保存原始 next，用于后续判断本次是「自身触发更新（null）」还是「父组件触发更新（非 null）」
        let originNext = next
        let vnodeHook: VNodeHook | null | undefined
        if (__DEV__) {
          pushWarningContext(next || instance.vnode)
        }

        // 在前置生命周期钩子（以及 props/slots 同步）期间禁止组件 effect 递归触发
        toggleRecurse(instance, false)
        if (next) {
          // 父组件触发的更新：先复用旧 DOM 引用，再通过 updateComponentPreRender 更新 instance.vnode、props、slots 并刷新 pre-watcher
          next.el = vnode.el
          updateComponentPreRender(instance, next, optimized)
        } else {
          // 自身状态变化触发的更新：组件 VNode 本身不变
          next = vnode
        }

        // beforeUpdate 钩子函数调用
        if (bu) {
          invokeArrayFns(bu)
        }
        // onVnodeBeforeUpdate 钩子函数调用
        if ((vnodeHook = next.props && next.props.onVnodeBeforeUpdate)) {
          invokeVNodeHook(vnodeHook, parent, next, vnode)
        }
        if (
          __COMPAT__ &&
          isCompatEnabled(DeprecationTypes.INSTANCE_EVENT_HOOKS, instance)
        ) {
          instance.emit('hook:beforeUpdate')
        }
        toggleRecurse(instance, true)

        // 重新执行 render 函数生成新的子树 VNode（同时重新收集最新依赖）
        if (__DEV__) {
          startMeasure(instance, `render`)
        }
        const nextTree = renderComponentRoot(instance)
        if (__DEV__) {
          endMeasure(instance, `render`)
        }
        // 取出旧子树并更新 instance.subTree 引用
        const prevTree = instance.subTree
        instance.subTree = nextTree

        if (__DEV__) {
          startMeasure(instance, `patch`)
        }
        // 对新旧子树进行 Diff & Patch：
        // 因为首次挂载后释放了 container 和 anchor，且节点可能经过 Teleport/Fragment 变化，
        // 这里直接根据 prevTree.el 动态计算父容器和下一个兄弟锚点
        patch(
          prevTree,
          nextTree,
          // 父节点可能已更改，如果它在 teleport 中
          hostParentNode(prevTree.el!)!,
          // 锚点可能已更改，如果它在 fragment 中
          getNextHostNode(prevTree),
          instance,
          parentSuspense,
          namespace,
        )
        if (__DEV__) {
          endMeasure(instance, `patch`)
        }
        // 更新组件 VNode 的真实 DOM 引用（根节点类型变化时 nextTree.el 可能是新节点）
        next.el = nextTree.el
        if (originNext === null) {
          // 自触发更新时，如果当前组件被高阶组件（HOC）包裹且根节点发生变化，需要同步更新外层 HOC 组件 VNode 的 el
          updateHOCHostEl(instance, nextTree.el)
        }
        // updated 钩子函数调用：推入后置渲染队列，确保 DOM 更新完毕后触发
        if (u) {
          queuePostRenderEffect(u, parentSuspense)
        }
        // onVnodeUpdated 钩子函数调用
        if ((vnodeHook = next.props && next.props.onVnodeUpdated)) {
          queuePostRenderEffect(
            () => invokeVNodeHook(vnodeHook!, parent, next!, vnode),
            parentSuspense,
          )
        }
        if (
          __COMPAT__ &&
          isCompatEnabled(DeprecationTypes.INSTANCE_EVENT_HOOKS, instance)
        ) {
          queuePostRenderEffect(
            () => instance.emit('hook:updated'),
            parentSuspense,
          )
        }

        if (__DEV__ || __FEATURE_PROD_DEVTOOLS__) {
          devtoolsComponentUpdated(instance)
        }

        if (__DEV__) {
          popWarningContext()
        }
      }
    }

    // 创建组件的响应式渲染副作用（ReactiveEffect）：
    // - fn: componentUpdateFn，执行时自动追踪模板/render 读取的响应式依赖
    // - trigger: NOOP（无自定义 trigger）
    // - scheduler: () => queueJob(update)，依赖变更时将更新推入微任务队列，实现异步批量更新与去重
    // - scope: instance.scope，绑定到组件作用域，组件卸载时统一 stop 清理依赖
    const effect = (instance.effect = new ReactiveEffect(
      componentUpdateFn,
      NOOP,
      () => queueJob(update),
      instance.scope, // track it in component's effect scope
    ))

    // 封装为调度任务挂载到 instance.update：
    // 只有 effect.dirty 为 true 时才真正执行 effect.run()，避免同一轮刷新中重复渲染
    const update: SchedulerJob = (instance.update = () => {
      if (effect.dirty) {
        effect.run()
      }
    })
    update.i = instance
    // 用组件 uid 作为任务 id：调度器会按 id 从小到大排序，保证父组件先于子组件更新，避免子组件无效重渲染
    update.id = instance.uid
    // allowRecurse：默认允许渲染 effect 自身递归调度（例如子组件更新触发父组件状态变化时）
    // #1801, #2043 component render effects should allow recursive updates
    toggleRecurse(instance, true)
    // 开发环境下绑定 onRenderTracked / onRenderTriggered 调试钩子
    if (__DEV__) {
      effect.onTrack = instance.rtc
        ? e => invokeArrayFns(instance.rtc!, e)
        : void 0
      effect.onTrigger = instance.rtg
        ? e => invokeArrayFns(instance.rtg!, e)
        : void 0
    }
    // 立即执行一次 update()，触发组件的首次渲染与挂载
    update()
  }

  /**
   * 组件重新渲染前的前置准备（由父组件触发子组件更新时调用）。
   * 负责切换组件 VNode 引用、同步最新的 props 与 slots，并在 render 执行前刷新由 props 变化触发的 pre-watcher。
   */
  const updateComponentPreRender = (
    instance: ComponentInternalInstance,
    nextVNode: VNode,
    optimized: boolean,
  ) => {
    // 1. 建立新 VNode 与当前组件实例的关联
    nextVNode.component = instance
    // 2. 暂存旧 props，并将 instance.vnode 切换为新 VNode、清空待更新指针 instance.next
    const prevProps = instance.vnode.props
    instance.vnode = nextVNode
    instance.next = null
    // 3. 同步更新组件的 props / attrs 和 slots
    updateProps(instance, nextVNode.props, prevProps, optimized)
    updateSlots(instance, nextVNode.children, optimized)

    // 4. props 更新可能触发了监听 props 的 pre 回调（如默认 flush: 'pre' 的 watch）：
    //    在执行组件 render 前先同步刷新它们，使其修改的状态能在本次渲染直接生效；
    //    期间暂停依赖追踪，防止 watcher 回调中访问的数据被误收集到当前渲染 effect 中
    pauseTracking()
    flushPreFlushCbs(instance)
    resetTracking()
  }

  const patchChildren: PatchChildrenFn = (
    n1,
    n2,
    container,
    anchor,
    parentComponent,
    parentSuspense,
    namespace: ElementNamespace,
    slotScopeIds,
    optimized = false,
  ) => {
    const c1 = n1 && n1.children
    const prevShapeFlag = n1 ? n1.shapeFlag : 0
    const c2 = n2.children

    const { patchFlag, shapeFlag } = n2
    // fast path
    if (patchFlag > 0) {
      if (patchFlag & PatchFlags.KEYED_FRAGMENT) {
        // this could be either fully-keyed or mixed (some keyed some not)
        // presence of patchFlag means children are guaranteed to be arrays
        patchKeyedChildren(
          c1 as VNode[],
          c2 as VNodeArrayChildren,
          container,
          anchor,
          parentComponent,
          parentSuspense,
          namespace,
          slotScopeIds,
          optimized,
        )
        return
      } else if (patchFlag & PatchFlags.UNKEYED_FRAGMENT) {
        // unkeyed
        patchUnkeyedChildren(
          c1 as VNode[],
          c2 as VNodeArrayChildren,
          container,
          anchor,
          parentComponent,
          parentSuspense,
          namespace,
          slotScopeIds,
          optimized,
        )
        return
      }
    }

    // children has 3 possibilities: text, array or no children.
    if (shapeFlag & ShapeFlags.TEXT_CHILDREN) {
      // text children fast path
      if (prevShapeFlag & ShapeFlags.ARRAY_CHILDREN) {
        unmountChildren(c1 as VNode[], parentComponent, parentSuspense)
      }
      if (c2 !== c1) {
        hostSetElementText(container, c2 as string)
      }
    } else {
      if (prevShapeFlag & ShapeFlags.ARRAY_CHILDREN) {
        // prev children was array
        if (shapeFlag & ShapeFlags.ARRAY_CHILDREN) {
          // two arrays, cannot assume anything, do full diff
          patchKeyedChildren(
            c1 as VNode[],
            c2 as VNodeArrayChildren,
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
          )
        } else {
          // no new children, just unmount old
          unmountChildren(c1 as VNode[], parentComponent, parentSuspense, true)
        }
      } else {
        // prev children was text OR null
        // new children is array OR null
        if (prevShapeFlag & ShapeFlags.TEXT_CHILDREN) {
          hostSetElementText(container, '')
        }
        // mount new if array
        if (shapeFlag & ShapeFlags.ARRAY_CHILDREN) {
          mountChildren(
            c2 as VNodeArrayChildren,
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
          )
        }
      }
    }
  }

  const patchUnkeyedChildren = (
    c1: VNode[],
    c2: VNodeArrayChildren,
    container: RendererElement,
    anchor: RendererNode | null,
    parentComponent: ComponentInternalInstance | null,
    parentSuspense: SuspenseBoundary | null,
    namespace: ElementNamespace,
    slotScopeIds: string[] | null,
    optimized: boolean,
  ) => {
    // c1和c2的初始化 确保不为null, 影响后面的操作
    c1 = c1 || EMPTY_ARR
    c2 = c2 || EMPTY_ARR
    // 获取c1和c2的操作
    const oldLength = c1.length
    const newLength = c2.length
    // 获取较小的哪个长度
    const commonLength = Math.min(oldLength, newLength)
    // 从0~commonLength一个个node节点进行patch操作
    let i
    for (i = 0; i < commonLength; i++) {
      const nextChild = (c2[i] = optimized
        ? cloneIfMounted(c2[i] as VNode)
        : normalizeVNode(c2[i]))
      patch(
        c1[i],
        nextChild,
        container,
        null,
        parentComponent,
        parentSuspense,
        namespace,
        slotScopeIds,
        optimized,
      )
    }
    // 如果旧节点 > 新节点的数量, 剩下与的全部移除remove
    if (oldLength > newLength) {
      // remove old
      unmountChildren(
        c1,
        parentComponent,
        parentSuspense,
        true,
        false,
        commonLength,
      )
    } else {
      // 如果新节点 > 旧节点的数量, 那么新节点剩下的全部mount
      // mount new
      mountChildren(
        c2,
        container,
        anchor,
        parentComponent,
        parentSuspense,
        namespace,
        slotScopeIds,
        optimized,
        commonLength,
      )
    }
  }

  // can be all-keyed or mixed
  const patchKeyedChildren = (
    c1: VNode[],
    c2: VNodeArrayChildren,
    container: RendererElement,
    parentAnchor: RendererNode | null,
    parentComponent: ComponentInternalInstance | null,
    parentSuspense: SuspenseBoundary | null,
    namespace: ElementNamespace,
    slotScopeIds: string[] | null,
    optimized: boolean,
  ) => {
    let i = 0 // 定义一个索引
    const l2 = c2.length // 获取新子节点数组的长度
    let e1 = c1.length - 1 // prev ending index // c1尾部的索引
    let e2 = l2 - 1 // next ending index // c2尾部的索引

    // 1. sync from start
    // (a b) c
    // (a b) d e
    // 从头部开始比较, 比如:
    // 旧的列表：[aaa, bbb, ccc, ddd, eee]
    // 新的列表: [aaa, bbb, ddd, ffff, ccc, eee]
    // 当比较到: [aaa, bbb]后就break
    while (i <= e1 && i <= e2) {
      const n1 = c1[i]
      const n2 = (c2[i] = optimized
        ? cloneIfMounted(c2[i] as VNode)
        : normalizeVNode(c2[i]))
      if (isSameVNodeType(n1, n2)) {
        patch(
          n1,
          n2,
          container,
          null,
          parentComponent,
          parentSuspense,
          namespace,
          slotScopeIds,
          optimized,
        )
      } else {
        break
      }
      i++
    }

    // 2. sync from end
    // a (b c)
    // d e (b c)
    // 从尾部开始比较, 比如:
    // 旧的列表：[ccc, ddd, eee]
    // 新的列表: [ddd, ffff, ccc, eee]
    // 当比较到: [eee]后就break
    while (i <= e1 && i <= e2) {
      const n1 = c1[e1]
      const n2 = (c2[e2] = optimized
        ? cloneIfMounted(c2[e2] as VNode)
        : normalizeVNode(c2[e2]))
      // 比如两个节点是否相同的Node类型(type和key都相同)
      if (isSameVNodeType(n1, n2)) {
        // 相同的自己内部在patch就可以了
        patch(
          n1,
          n2,
          container,
          null,
          parentComponent,
          parentSuspense,
          namespace,
          slotScopeIds,
          optimized,
        )
      } else {
        break
      }
      e1--
      e2--
    }

    // 3. common sequence + mount
    // (a b)
    // (a b) c
    // i = 2, e1 = 1, e2 = 2
    // (a b)
    // c (a b)
    // i = 0, e1 = -1, e2 = 0
    // 这里是处理新的数组长度大于旧的数组
    // 旧的列表：[a, b, c]
    // 新的列表：[a, b, c, d, e]
    // 经过上面的代码会形成的结构是 i = 3 e1 = 2 e2 = 4
    // 从i=3位置, 一直遍历到e2=4的位置, 并且这些是进行mount操作

    // 旧的列表：[c, d, e] e1
    // 新的列表：[a, b, c, d, e]
    // 默认 i = 0 e1 = 2 e2 = 4
    // 经过上面的代码会形成的结构是 i = 0 e1 = -1 e2 = 1
    // 从i=0位置, 一直遍历到e2=1的位置, 并且这些是进行mount操作
    if (i > e1) {
      if (i <= e2) {
        const nextPos = e2 + 1
        const anchor = nextPos < l2 ? (c2[nextPos] as VNode).el : parentAnchor
        while (i <= e2) {
          patch(
            null,
            (c2[i] = optimized
              ? cloneIfMounted(c2[i] as VNode)
              : normalizeVNode(c2[i])),
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
          )
          i++
        }
      }
    }

    // 4. common sequence + unmount
    // (a b) c
    // (a b)
    // i = 2, e1 = 2, e2 = 1
    // a (b c)
    // (b c)
    // i = 0, e1 = 0, e2 = -1

    // 旧的列表：[a, b, c, d, e]
    // 新的列表：[a, b, c]
    // 经过上面的代码会形成的结构是 i = 3 e1 = 4 e2 = 2
    // 从i=3位置, 一直遍历到e1=4的位置, 并且这些是进行unmount操作

    // 旧的列表：[a, b, c, d, e]
    // 新的列表：[c, d, e]
    // 初始状态: i = 0 e1 = 4 e2 = 2
    // 经过上面的代码会形成的结构是 i = 0 e1 = 1 e2 = -1
    // 从i=0位置, 一直遍历到e1=1的位置, 并且这些是进行unmount操作
    else if (i > e2) {
      while (i <= e1) {
        unmount(c1[i], parentComponent, parentSuspense, true)
        i++
      }
    }

    // 5. unknown sequence
    // 旧的列表：a b [c d e] f g  e1原始值是6
    // 新的列表: a b [d e c h] f g // e2原始值是7
    // 经过上面的操作后是什么情况:
    // i = 2 e1 = 4, e2 = 5
    else {
      const s1 = i // prev starting index
      const s2 = i // next starting index

      // 5.1 build key:index map for newChildren
      // 为新的节点, 构建一个索引映射: 目的是快速定位key在数组中的位置
      // Map({ d: 2, e: 3, c: 4, h: 5 })
      const keyToNewIndexMap: Map<PropertyKey, number> = new Map()
      for (i = s2; i <= e2; i++) {
        const nextChild = (c2[i] = optimized
          ? cloneIfMounted(c2[i] as VNode)
          : normalizeVNode(c2[i]))
        if (nextChild.key != null) {
          if (__DEV__ && keyToNewIndexMap.has(nextChild.key)) {
            warn(
              `Duplicate keys found during update:`,
              JSON.stringify(nextChild.key),
              `Make sure keys are unique.`,
            )
          }
          keyToNewIndexMap.set(nextChild.key, i)
        }
      }

      // 5.2 loop through old children left to be patched and try to patch
      // matching nodes & remove nodes that are no longer present
      // 处理旧节点数组中剩余的, 有哪些是需要更新的, 哪些是需要移除的.
      // keyToNewIndexMap: Map({ d: 2, e: 3, c: 4, h: 5 })
      // 初始i = 2, e1 = 4, e2 = 5
      // 旧的列表：[c, d, e]
      // 新的列表：[d, e, c, h]
      // newIndexToOldIndexMap: [0, 0, 0, 0]

      // 遍历旧节点[c, d, e]
      // 处理c:
      // 从keyToNewIndexMap能找到c对应的是4
      // newIndexToOldIndexMap[4-2(旧索引的开始位置)] = i + 1 = 3
      // newIndexToOldIndexMap: [0, 0, 3, 0]
      // 处理d:
      // 从keyToNewIndexMap能找到d对应的是2
      // newIndexToOldIndexMap[2-2] = i + 1 = 4
      // newIndexToOldIndexMap: [4, 0, 3, 0]
      // 处理e:
      // 从keyToNewIndexMap能找到e对应的是3
      // newIndexToOldIndexMap[3-2] = i + 1 = 5
      // newIndexToOldIndexMap: [4, 5, 3, 0]

      let j
      let patched = 0 // 记录已经处理的节点数
      const toBePatched = e2 - s2 + 1 // 计算需要处理的新节点总数
      let moved = false // 记录一下是否需要移动
      // used to track whether any node has moved
      let maxNewIndexSoFar = 0 // 记录最大新节点的索引
      // works as Map<newIndex, oldIndex>
      // Note that oldIndex is offset by +1
      // and oldIndex = 0 is a special value indicating the new node has
      // no corresponding old node.
      // used for determining longest stable subsequence
      // 建立一个新索引到旧索引的映射数组
      // 请注意，旧索引会增加 1，且旧索引为 0 是一个特殊值，表示新节点没有对应的旧节点。此值用于确定最长稳定子序列。
      const newIndexToOldIndexMap = new Array(toBePatched)
      // 遍历toBePatched并且初始化都是0：newIndexToOldIndexMap: [0, 0, 0, 0]
      for (i = 0; i < toBePatched; i++) newIndexToOldIndexMap[i] = 0
      // 遍历旧节点: [c, d, e]
      for (i = s1; i <= e1; i++) {
        const prevChild = c1[i]
        // 如果patched已经达到了toBePatched, 表示新节点都已经处理过了, 剩下的旧节点就直接移除
        if (patched >= toBePatched) {
          // all new children have been patched so this can only be a removal
          unmount(prevChild, parentComponent, parentSuspense, true)
          continue
        }
        // 尝试在新节点中找到与旧节点匹配的节点
        let newIndex
        if (prevChild.key != null) {
          // 旧节点有key, 直接通过key获取索引
          newIndex = keyToNewIndexMap.get(prevChild.key)
        } else {
          // 旧节点没有 key（常见场景：:key="item.id" 部分数据缺失 id、手写 h()/JSX/插槽的无 key 数组全量 diff、或有/无 key 混写）
          // 无 key 节点不会存入 keyToNewIndexMap，无法 O(1) 查表，只能退化为线性遍历新节点乱序区间 [s2, e2] 查找可复用节点
          for (j = s2; j <= e2; j++) {
            if (
              // 1. 确认新节点 c2[j] 尚未被前面的旧节点配对（值为 0 表示未匹配），避免多个同类型无 key 旧节点重复匹配同一个新节点
              newIndexToOldIndexMap[j - s2] === 0 &&
              // 2. 确认新旧节点类型相同且 key 一致（prevChild.key 为 null，顺带确保 c2[j] 同样无 key，不会误抢有 key 节点）
              isSameVNodeType(prevChild, c2[j] as VNode)
            ) {
              // 找到第一个符合条件的新节点，记录索引并终止查找（若整轮都未找到，newIndex 保持 undefined，下面会卸载旧节点）
              newIndex = j
              break
            }
          }
        }
        // 如果newIndex没有定义, 直接unmount旧节点
        if (newIndex === undefined) {
          unmount(prevChild, parentComponent, parentSuspense, true)
        } else {
          // 如果找到了匹配的新节点, patch旧节点到新节点就可以了
          // 记录「新节点相对索引（newIndex - s2）」到「旧节点索引 + 1」的映射
          // +1 是为了避开 0（0 表示该新节点在旧列表中不存在，后续需要挂载）
          newIndexToOldIndexMap[newIndex - s2] = i + 1
          // 判断节点是否发生了位置移动：
          // 按旧列表顺序依次遍历时，若对应的 newIndex 始终保持递增，说明相对顺序未变，无需移动
          if (newIndex >= maxNewIndexSoFar) {
            maxNewIndexSoFar = newIndex
          } else {
            // 出现 newIndex 小于之前记录的最大索引，说明存在节点交叉换位，标记需要移动（后续 5.3 会计算最长递增子序列）
            moved = true
          }
          patch(
            prevChild,
            c2[newIndex] as VNode,
            container,
            null,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
          )
          patched++
        }
      }

      // 5.3 move and mount
      // generate longest stable subsequence only when nodes have moved
      // 获取到的newIndexToOldIndexMap
      // newIndexToOldIndexMap: [4, 5, 3, 0]
      // increasingNewIndexSequence: [0, 1], 为什么是[0, 1], 因为它返回的是索引
      // [4, 5, 3, 0]
      // [0, 1]

      // 倒序遍历: [4, 5, 3, 0]接下来的操作就是mount和move
      // 遍历0, 那么mount
      // 遍历3, 移动到后面的位置, 也就是会变成 [d e c h], 最终的次序就完成了
      // 后续遍历5, 4已经已经是正确的位置了, 所以不需要移动了
      const increasingNewIndexSequence = moved
        ? getSequence(newIndexToOldIndexMap)
        : EMPTY_ARR
      j = increasingNewIndexSequence.length - 1
      // looping backwards so that we can use last patched node as anchor
      // 正序遍历时右边作为 insertBefore 锚点的节点可能还没挂载或还没移到最终位置，而倒序遍历能保证每处理一个节点时，它右边的锚点节点必定已挂载且已就位。
      // 倒序遍历，是为了让我们能使用上一个刚刚被处理过的节点作为锚点
      // insertBefore 的第二个参数是锚点, 正序遍历无法保证“当前节点后面的那个节点一定是稳定且最终的状态”。
      for (i = toBePatched - 1; i >= 0; i--) {
        const nextIndex = s2 + i
        const nextChild = c2[nextIndex] as VNode
        // 计算当前节点挂载或移动时的插入锚点（将 nextChild 插入到 anchor 之前）：
        // - 若后面还有节点（nextIndex + 1 < l2），因采用倒序遍历，c2[nextIndex + 1] 必然已挂载并处于正确位置，直接取其 el 作为锚点
        // - 若已是新列表最后一个节点，则回退到 parentAnchor（普通元素为 null 追加到末尾，Fragment 为其结束锚点）
        const anchor =
          nextIndex + 1 < l2 ? (c2[nextIndex + 1] as VNode).el : parentAnchor
        if (newIndexToOldIndexMap[i] === 0) {
          // mount new
          patch(
            null,
            nextChild,
            container,
            anchor,
            parentComponent,
            parentSuspense,
            namespace,
            slotScopeIds,
            optimized,
          )
        } else if (moved) {
          // 如果满足以下任一条件，则需要移动当前节点：
          // 1. j < 0：最长递增子序列中的稳定节点已全部匹配完毕（或不存在稳定子序列，如完全反转）
          // 2. i !== increasingNewIndexSequence[j]：当前节点不在最长递增子序列中，相对位置发生了变化
          if (j < 0 || i !== increasingNewIndexSequence[j]) {
            // 将节点移动到 anchor 之前，完成重新排序
            move(nextChild, container, anchor, MoveType.REORDER)
          } else {
            // 命中最长递增子序列：当前节点相对位置稳定、无需移动 DOM，指针 j 前移继续匹配下一个稳定节点
            j--
          }
        }
      }
    }
  }

  const move: MoveFn = (
    vnode, // 需要移动的虚拟节点
    container, // 移动到的目标容器
    anchor, // 插入位置的锚点
    moveType,
    parentSuspense = null,
  ) => {
    // 获取vnode的属性
    const { el, type, transition, children, shapeFlag } = vnode
    // 处理组件节点
    if (shapeFlag & ShapeFlags.COMPONENT) {
      // 递归调用move方法, 将subStree传入
      move(vnode.component!.subTree, container, anchor, moveType)
      return
    }
    // 处理suspense
    if (__FEATURE_SUSPENSE__ && shapeFlag & ShapeFlags.SUSPENSE) {
      vnode.suspense!.move(container, anchor, moveType)
      return
    }
    // 处理TELEPORT
    if (shapeFlag & ShapeFlags.TELEPORT) {
      ;(type as typeof TeleportImpl).move(vnode, container, anchor, internals)
      return
    }
    // 处理Fragment
    if (type === Fragment) {
      // 将el插入到container中
      hostInsert(el!, container, anchor)
      // 遍历每一个子节点, 将每一个子节点插入到container中
      for (let i = 0; i < (children as VNode[]).length; i++) {
        move((children as VNode[])[i], container, anchor, moveType)
      }
      // 将vnode的anchor插入到container
      hostInsert(vnode.anchor!, container, anchor)
      return
    }
    // 处理静态节点
    if (type === Static) {
      moveStaticNode(vnode, container, anchor)
      return
    }

    // single nodes
    // 处理单个节点
    // 是否需要执行过渡动画
    const needTransition =
      moveType !== MoveType.REORDER &&
      shapeFlag & ShapeFlags.ELEMENT &&
      transition
    if (needTransition) {
      if (moveType === MoveType.ENTER) {
        transition!.beforeEnter(el!)
        hostInsert(el!, container, anchor)
        queuePostRenderEffect(() => transition!.enter(el!), parentSuspense)
      } else {
        const { leave, delayLeave, afterLeave } = transition!
        const remove = () => hostInsert(el!, container, anchor)
        const performLeave = () => {
          leave(el!, () => {
            remove()
            afterLeave && afterLeave()
          })
        }
        if (delayLeave) {
          delayLeave(el!, remove, performLeave)
        } else {
          performLeave()
        }
      }
    } else {
      // 将DOM元素插入到container
      hostInsert(el!, container, anchor)
    }
  }

  const unmount: UnmountFn = (
    vnode,
    parentComponent,
    parentSuspense,
    doRemove = false,
    optimized = false,
  ) => {
    const {
      type,
      props,
      ref,
      children,
      dynamicChildren,
      shapeFlag,
      patchFlag,
      dirs,
      cacheIndex,
    } = vnode

    if (patchFlag === PatchFlags.BAIL) {
      optimized = false
    }

    // unset ref
    if (ref != null) {
      setRef(ref, null, parentSuspense, vnode, true)
    }

    // #6593 should clean memo cache when unmount
    if (cacheIndex != null) {
      parentComponent!.renderCache[cacheIndex] = undefined
    }

    if (shapeFlag & ShapeFlags.COMPONENT_SHOULD_KEEP_ALIVE) {
      ;(parentComponent!.ctx as KeepAliveContext).deactivate(vnode)
      return
    }

    const shouldInvokeDirs = shapeFlag & ShapeFlags.ELEMENT && dirs
    const shouldInvokeVnodeHook = !isAsyncWrapper(vnode)

    let vnodeHook: VNodeHook | undefined | null
    if (
      shouldInvokeVnodeHook &&
      (vnodeHook = props && props.onVnodeBeforeUnmount)
    ) {
      invokeVNodeHook(vnodeHook, parentComponent, vnode)
    }

    if (shapeFlag & ShapeFlags.COMPONENT) {
      unmountComponent(vnode.component!, parentSuspense, doRemove)
    } else {
      if (__FEATURE_SUSPENSE__ && shapeFlag & ShapeFlags.SUSPENSE) {
        vnode.suspense!.unmount(parentSuspense, doRemove)
        return
      }

      if (shouldInvokeDirs) {
        invokeDirectiveHook(vnode, null, parentComponent, 'beforeUnmount')
      }

      if (shapeFlag & ShapeFlags.TELEPORT) {
        ;(vnode.type as typeof TeleportImpl).remove(
          vnode,
          parentComponent,
          parentSuspense,
          internals,
          doRemove,
        )
      } else if (
        dynamicChildren &&
        // #5154
        // when v-once is used inside a block, setBlockTracking(-1) marks the
        // parent block with hasOnce: true
        // so that it doesn't take the fast path during unmount - otherwise
        // components nested in v-once are never unmounted.
        !dynamicChildren.hasOnce &&
        // #1153: fast path should not be taken for non-stable (v-for) fragments
        (type !== Fragment ||
          (patchFlag > 0 && patchFlag & PatchFlags.STABLE_FRAGMENT))
      ) {
        // fast path for block nodes: only need to unmount dynamic children.
        unmountChildren(
          dynamicChildren,
          parentComponent,
          parentSuspense,
          false,
          true,
        )
      } else if (
        (type === Fragment &&
          patchFlag &
            (PatchFlags.KEYED_FRAGMENT | PatchFlags.UNKEYED_FRAGMENT)) ||
        (!optimized && shapeFlag & ShapeFlags.ARRAY_CHILDREN)
      ) {
        unmountChildren(children as VNode[], parentComponent, parentSuspense)
      }

      if (doRemove) {
        remove(vnode)
      }
    }

    if (
      (shouldInvokeVnodeHook &&
        (vnodeHook = props && props.onVnodeUnmounted)) ||
      shouldInvokeDirs
    ) {
      queuePostRenderEffect(() => {
        vnodeHook && invokeVNodeHook(vnodeHook, parentComponent, vnode)
        shouldInvokeDirs &&
          invokeDirectiveHook(vnode, null, parentComponent, 'unmounted')
      }, parentSuspense)
    }
  }

  const remove: RemoveFn = vnode => {
    const { type, el, anchor, transition } = vnode
    if (type === Fragment) {
      if (
        __DEV__ &&
        vnode.patchFlag > 0 &&
        vnode.patchFlag & PatchFlags.DEV_ROOT_FRAGMENT &&
        transition &&
        !transition.persisted
      ) {
        ;(vnode.children as VNode[]).forEach(child => {
          if (child.type === Comment) {
            hostRemove(child.el!)
          } else {
            remove(child)
          }
        })
      } else {
        removeFragment(el!, anchor!)
      }
      return
    }

    if (type === Static) {
      removeStaticNode(vnode)
      return
    }

    const performRemove = () => {
      hostRemove(el!)
      if (transition && !transition.persisted && transition.afterLeave) {
        transition.afterLeave()
      }
    }

    if (
      vnode.shapeFlag & ShapeFlags.ELEMENT &&
      transition &&
      !transition.persisted
    ) {
      const { leave, delayLeave } = transition
      const performLeave = () => leave(el!, performRemove)
      if (delayLeave) {
        delayLeave(vnode.el!, performRemove, performLeave)
      } else {
        performLeave()
      }
    } else {
      performRemove()
    }
  }

  const removeFragment = (cur: RendererNode, end: RendererNode) => {
    // For fragments, directly remove all contained DOM nodes.
    // (fragment child nodes cannot have transition)
    let next
    while (cur !== end) {
      next = hostNextSibling(cur)!
      hostRemove(cur)
      cur = next
    }
    hostRemove(end)
  }

  const unmountComponent = (
    instance: ComponentInternalInstance,
    parentSuspense: SuspenseBoundary | null,
    doRemove?: boolean,
  ) => {
    if (__DEV__ && instance.type.__hmrId) {
      unregisterHMR(instance)
    }

    const { bum, scope, update, subTree, um, m, a } = instance
    invalidateMount(m)
    invalidateMount(a)

    // beforeUnmount hook
    if (bum) {
      invokeArrayFns(bum)
    }

    if (
      __COMPAT__ &&
      isCompatEnabled(DeprecationTypes.INSTANCE_EVENT_HOOKS, instance)
    ) {
      instance.emit('hook:beforeDestroy')
    }

    // stop effects in component scope
    scope.stop()

    // update may be null if a component is unmounted before its async
    // setup has resolved.
    if (update) {
      // so that scheduler will no longer invoke it
      update.active = false
      unmount(subTree, instance, parentSuspense, doRemove)
    }
    // unmounted hook
    if (um) {
      queuePostRenderEffect(um, parentSuspense)
    }
    if (
      __COMPAT__ &&
      isCompatEnabled(DeprecationTypes.INSTANCE_EVENT_HOOKS, instance)
    ) {
      queuePostRenderEffect(
        () => instance.emit('hook:destroyed'),
        parentSuspense,
      )
    }
    queuePostRenderEffect(() => {
      instance.isUnmounted = true
    }, parentSuspense)

    // A component with async dep inside a pending suspense is unmounted before
    // its async dep resolves. This should remove the dep from the suspense, and
    // cause the suspense to resolve immediately if that was the last dep.
    if (
      __FEATURE_SUSPENSE__ &&
      parentSuspense &&
      parentSuspense.pendingBranch &&
      !parentSuspense.isUnmounted &&
      instance.asyncDep &&
      !instance.asyncResolved &&
      instance.suspenseId === parentSuspense.pendingId
    ) {
      parentSuspense.deps--
      if (parentSuspense.deps === 0) {
        parentSuspense.resolve()
      }
    }

    if (__DEV__ || __FEATURE_PROD_DEVTOOLS__) {
      devtoolsComponentRemoved(instance)
    }
  }

  const unmountChildren: UnmountChildrenFn = (
    children,
    parentComponent,
    parentSuspense,
    doRemove = false,
    optimized = false,
    start = 0,
  ) => {
    for (let i = start; i < children.length; i++) {
      unmount(children[i], parentComponent, parentSuspense, doRemove, optimized)
    }
  }

  const getNextHostNode: NextFn = vnode => {
    if (vnode.shapeFlag & ShapeFlags.COMPONENT) {
      return getNextHostNode(vnode.component!.subTree)
    }
    if (__FEATURE_SUSPENSE__ && vnode.shapeFlag & ShapeFlags.SUSPENSE) {
      return vnode.suspense!.next()
    }
    const el = hostNextSibling((vnode.anchor || vnode.el)!)
    // #9071, #9313
    // teleported content can mess up nextSibling searches during patch so
    // we need to skip them during nextSibling search
    const teleportEnd = el && el[TeleportEndKey]
    return teleportEnd ? hostNextSibling(teleportEnd) : el
  }

  let isFlushing = false
  // vnode是新的VNode, container._vnode是旧的VNode
  const render: RootRenderFunction = (vnode, container, namespace) => {
    if (vnode == null) {
      if (container._vnode) {
        // 两个if判断得出结论是新VNode为null, 旧VNode存在, 那么执行卸载操作
        unmount(container._vnode, null, null, true)
      }
    } else {
      /**
       * 参数一: 旧的VNode(第一次一定是undefined, 所以执行的就是mount操作)
       * 参数二: 新的VNode
       * 参数三: 容器
       */
      patch(
        container._vnode || null,
        vnode,
        container,
        null,
        null,
        null,
        namespace,
      )
    }
    if (!isFlushing) {
      isFlushing = true
      flushPreFlushCbs()
      flushPostFlushCbs()
      isFlushing = false
    }
    container._vnode = vnode
  }

  const internals: RendererInternals = {
    p: patch,
    um: unmount,
    m: move,
    r: remove,
    mt: mountComponent,
    mc: mountChildren,
    pc: patchChildren,
    pbc: patchBlockChildren,
    n: getNextHostNode,
    o: options,
  }

  let hydrate: ReturnType<typeof createHydrationFunctions>[0] | undefined
  let hydrateNode: ReturnType<typeof createHydrationFunctions>[1] | undefined
  if (createHydrationFns) {
    ;[hydrate, hydrateNode] = createHydrationFns(
      internals as RendererInternals<Node, Element>,
    )
  }

  return {
    render, // 核心渲染函数：在 baseCreateRenderer 内部单独定义，基于传入的 options（节点原子操作）组装出通用的 Diff / Patch / 调度引擎
    hydrate, // SSR 水合函数
    /**
     * 外面调用 createApp 时，本质上就是调用 createAppAPI 的返回值（高阶函数 / 柯里化）。
     *
     * 【options、render 与 createApp 的关系及职责划分】
     * 1. options（外部传入）：仅提供底层平台特定的“原子操作”（如 createElement, insert, patchProp 等 nodeOps）。
     * 2. render（内部单独定义）：在 baseCreateRenderer 中实现，负责平台通用的 VNode Diff、组件生命周期、异步更新队列等核心渲染流程，
     *    并通过闭包直接调用上述 options 完成最终的宿主环境操作。
     * 3. createApp（高阶函数包装）：通过 createApp 工厂函数。
     *
     * 【为什么这里使用柯里化 / 偏函数（Currying）？】
     * 1. 跨平台与通用逻辑解耦（Platform-Agnostic）：
     *    App 实例管理（如 app.use、app.component、app.directive、context 管理等）在各平台是通用的，定义在 runtime-core 中；
     *    而具体的渲染操作（render/hydrate）是平台相关的（如 runtime-dom 用于浏览器、runtime-test 用于测试、自定义渲染器等）。
     *    通过柯里化提前将平台特有的 render/hydrate 注入并锁定在闭包中，使得通用 App 在 mount 时能直接调用对应的渲染器，而无需耦合平台细节。
     * 2. 支持自定义渲染器（Custom Renderer）：
     *    当开发者通过 createRenderer(customOptions) 创建自定义渲染器时，baseCreateRenderer 会基于 customOptions 组装出专属的 render，
     *    并自动生成绑定了该平台 render 的专属 createApp 方法。
     * 3. 关注点分离（Separation of Concerns）：
     *    renderer.ts 专注于 diff/patch 和渲染流ateAppAPI(render, hydrate) 将本渲染器内部生成的 render 注入并锁定在闭包中，
     *    返回一个绑定了该平台专属 render 的 程，apiCreateApp.ts 专注于 App 实例与插件体系，通过柯里化作为胶水层优雅连接。
     */
    createApp: createAppAPI(render, hydrate),
  }
}

function resolveChildrenNamespace(
  { type, props }: VNode,
  currentNamespace: ElementNamespace,
): ElementNamespace {
  return (currentNamespace === 'svg' && type === 'foreignObject') ||
    (currentNamespace === 'mathml' &&
      type === 'annotation-xml' &&
      props &&
      props.encoding &&
      props.encoding.includes('html'))
    ? undefined
    : currentNamespace
}

function toggleRecurse(
  { effect, update }: ComponentInternalInstance,
  allowed: boolean,
) {
  effect.allowRecurse = update.allowRecurse = allowed
}

export function needTransition(
  parentSuspense: SuspenseBoundary | null,
  transition: TransitionHooks | null,
) {
  return (
    (!parentSuspense || (parentSuspense && !parentSuspense.pendingBranch)) &&
    transition &&
    !transition.persisted
  )
}

/**
 * 遍历并同步静态子节点的真实 DOM 引用（`el`）。
 *
 * 在 Block Tree 优化模式下，`patchBlockChildren` 只会更新 `dynamicChildren` 中的动态节点，
 * 静态子节点会被跳过而导致新树中的 `vnode.el` 为 `null`。以下两类场景需要用本函数补齐 `el`：
 * 1. #1156（开发期 HMR）：热更新会退化为全量 diff，必须保证 block 内所有层级的静态节点都继承了 `el`（`shallow = false` 深度遍历）。
 * 2. #2080 / #2134（带 key 的 `<template v-for>`、组件根 Fragment、Teleport）：
 *    节点整体移动时会直接搬运其根级子节点，需确保第一层静态子节点都继承了 `el`（`shallow = true` 浅层遍历）。
 *
 * @param n1      旧 VNode
 * @param n2      新 VNode
 * @param shallow 是否仅浅层遍历当前直接子节点（默认 false，会递归向下遍历）
 */
export function traverseStaticChildren(n1: VNode, n2: VNode, shallow = false) {
  const ch1 = n1.children
  const ch2 = n2.children
  if (isArray(ch1) && isArray(ch2)) {
    for (let i = 0; i < ch1.length; i++) {
      // 仅在模板编译优化路径下调用，数组子节点保证均为 VNode
      const c1 = ch1[i] as VNode
      let c2 = ch2[i] as VNode
      // 处理普通元素节点且非子 Block（有 dynamicChildren 的子 Block 会在 patchBlockChildren 中自行更新）
      if (c2.shapeFlag & ShapeFlags.ELEMENT && !c2.dynamicChildren) {
        // patchFlag <= 0（纯静态/静态提升）或仅需 hydration 的元素不会被 patchBlockChildren 处理，需手动继承 el
        if (c2.patchFlag <= 0 || c2.patchFlag === PatchFlags.NEED_HYDRATION) {
          // 静态提升的 VNode 可能被多处共享，赋值前先 cloneIfMounted 避免污染原共享对象
          c2 = ch2[i] = cloneIfMounted(ch2[i] as VNode)
          c2.el = c1.el
        }
        // 非浅层模式且未退出优化（BAIL）时，继续递归处理其后代中的静态子节点
        if (!shallow && c2.patchFlag !== PatchFlags.BAIL)
          traverseStaticChildren(c1, c2)
      }
      // #6852：静态文本节点同样需要继承旧节点的 el
      if (c2.type === Text) {
        c2.el = c1.el
      }
      // 开发模式下继承普通注释节点的 el（跳过已有 el 的占位注释，如 v-if 占位节点已在 block patch 中获得 el）
      if (__DEV__ && c2.type === Comment && !c2.el) {
        c2.el = c1.el
      }
    }
  }
}

// https://en.wikipedia.org/wiki/Longest_increasing_subsequence
function getSequence(arr: number[]): number[] {
  const p = arr.slice()
  const result = [0]
  let i, j, u, v, c
  const len = arr.length
  for (i = 0; i < len; i++) {
    const arrI = arr[i]
    if (arrI !== 0) {
      j = result[result.length - 1]
      if (arr[j] < arrI) {
        p[i] = j
        result.push(i)
        continue
      }
      u = 0
      v = result.length - 1
      while (u < v) {
        c = (u + v) >> 1
        if (arr[result[c]] < arrI) {
          u = c + 1
        } else {
          v = c
        }
      }
      if (arrI < arr[result[u]]) {
        if (u > 0) {
          p[i] = result[u - 1]
        }
        result[u] = i
      }
    }
  }
  u = result.length
  v = result[u - 1]
  while (u-- > 0) {
    result[u] = v
    v = p[v]
  }
  return result
}

function locateNonHydratedAsyncRoot(
  instance: ComponentInternalInstance,
): ComponentInternalInstance | undefined {
  const subComponent = instance.subTree.component
  if (subComponent) {
    if (subComponent.asyncDep && !subComponent.asyncResolved) {
      return subComponent
    } else {
      return locateNonHydratedAsyncRoot(subComponent)
    }
  }
}

export function invalidateMount(hooks: LifecycleHook) {
  if (hooks) {
    for (let i = 0; i < hooks.length; i++) hooks[i].active = false
  }
}
