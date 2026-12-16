import {
  type ComponentInternalInstance,
  type Data,
  type FunctionalComponent,
  getComponentName,
} from './component'
import {
  Comment,
  type VNode,
  type VNodeArrayChildren,
  blockStack,
  cloneVNode,
  createVNode,
  isVNode,
  normalizeVNode,
} from './vnode'
import { ErrorCodes, handleError } from './errorHandling'
import { PatchFlags, ShapeFlags, isModelListener, isOn } from '@vue/shared'
import { warn } from './warning'
import { isHmrUpdating } from './hmr'
import type { NormalizedProps } from './componentProps'
import { isEmitListener } from './componentEmits'
import { setCurrentRenderingInstance } from './componentRenderContext'
import {
  DeprecationTypes,
  isCompatEnabled,
  warnDeprecation,
} from './compat/compatConfig'
import { shallowReadonly } from '@vue/reactivity'

/**
 * dev only flag to track whether $attrs was used during render.
 * If $attrs was used during render then the warning for failed attrs
 * fallthrough can be suppressed.
 */
let accessedAttrs: boolean = false

export function markAttrsAccessed() {
  accessedAttrs = true
}

type SetRootFn = ((root: VNode) => void) | undefined

/**
 * 执行组件的 render 函数生成子树根 VNode，并完成透传属性、指令和过渡钩子的继承。
 *
 * 主要流程：
 * 1. 切换全局渲染上下文 `currentRenderingInstance`（供插槽 `withCtx`、scopeId 绑定等读取）。
 * 2. 区分有状态组件 / 函数式组件调用 `render`，用 `normalizeVNode` 将返回值标准化为合法 VNode
 *    （渲染抛错时清空 `blockStack` 并降级为注释节点）。
 * 3. 处理透传属性（`fallthroughAttrs`）：当 `inheritAttrs !== false` 且为单元素/组件根时合并到根节点；
 *    多根/文本根且未手动使用 `$attrs` 时在开发环境发出警告。
 * 4. 将挂载在组件 VNode 上的运行时指令（`vnode.dirs`）和 `<Transition>` 数据（`vnode.transition`）继承到根节点。
 * 5. 恢复先前的 `currentRenderingInstance` 并返回最终子树根 VNode。
 */
export function renderComponentRoot(
  instance: ComponentInternalInstance,
): VNode {
  const {
    type: Component,
    vnode,
    proxy,
    withProxy,
    propsOptions: [propsOptions],
    slots,
    attrs,
    emit,
    render,
    renderCache,
    props,
    data,
    setupState,
    ctx,
    inheritAttrs,
  } = instance
  // 切换当前正在渲染的组件实例（用于插槽 withCtx 绑定所有者、样式 scopeId 注入等），并保存外层实例以便结束后恢复
  const prev = setCurrentRenderingInstance(instance)

  let result
  let fallthroughAttrs
  if (__DEV__) {
    // 重置标记：用于检测本次 render 是否手动访问了 $attrs，避免重复提示透传失败警告
    accessedAttrs = false
  }

  try {
    if (vnode.shapeFlag & ShapeFlags.STATEFUL_COMPONENT) {
      // 1. 有状态组件：运行时模板编译使用 withProxy（适配 with(_ctx) 块），常规情况使用 instance.proxy
      const proxyToUse = withProxy || proxy
      // 在开发环境中，如果 setupState 来自 <script setup>，并且访问了 'this'，发出警告
      const thisProxy =
        __DEV__ && setupState.__isScriptSetup
          ? new Proxy(proxyToUse!, {
              get(target, key, receiver) {
                warn(
                  `Property '${String(
                    key,
                  )}' was accessed via 'this'. Avoid using 'this' in templates.`,
                )
                return Reflect.get(target, key, receiver)
              },
            })
          : proxyToUse
      // 调用 render 函数（入参依次对应编译产物签名：_ctx, _cache, $props, $setup, $data, $options）
      // 并通过 normalizeVNode 确保返回值一定是合法 VNode（处理数组/字符串/null 等情况）
      result = normalizeVNode(
        render!.call(
          thisProxy,
          proxyToUse!,
          renderCache,
          __DEV__ ? shallowReadonly(props) : props,
          setupState,
          data,
          ctx,
        ),
      )
      fallthroughAttrs = attrs
    } else {
      // 2. 函数式组件：本身无实例状态，直接将组件函数当作 render(props, { attrs, slots, emit }) 调用
      const render = Component as FunctionalComponent
      if (__DEV__ && attrs === props) {
        markAttrsAccessed()
      }
      result = normalizeVNode(
        render.length > 1
          ? render(
              __DEV__ ? shallowReadonly(props) : props,
              __DEV__
                ? {
                    get attrs() {
                      markAttrsAccessed()
                      return shallowReadonly(attrs)
                    },
                    slots,
                    emit,
                  }
                : { attrs, slots, emit },
            )
          : render(
              __DEV__ ? shallowReadonly(props) : props,
              null as any,
            ),
      )
      // 函数式组件声明了 props 时 attrs 即非 prop 属性；未声明 props 时仅透传 class/style/事件监听器
      fallthroughAttrs = Component.props
        ? attrs
        : getFunctionalFallthrough(attrs)
    }
  } catch (err) {
    // 渲染异常兜底：清空编译优化的 blockStack 防止后续 openBlock 栈失衡，上报错误并降级为空注释节点
    blockStack.length = 0
    handleError(err, instance, ErrorCodes.RENDER_FUNCTION)
    result = createVNode(Comment)
  }

  // 3. 透传属性合并（attrs fallthrough）
  let root = result
  let setRoot: SetRootFn = undefined
  if (
    __DEV__ &&
    result.patchFlag > 0 &&
    result.patchFlag & PatchFlags.DEV_ROOT_FRAGMENT
  ) {
    // 开发环境下，模板顶层注释会让单根模板被包装成 Fragment；
    // 这里定位其中唯一的真实子节点作为 root，并在修改后通过 setRoot 写回原 Fragment
    ;[root, setRoot] = getChildRoot(result)
  }

  if (fallthroughAttrs && inheritAttrs !== false) {
    const keys = Object.keys(fallthroughAttrs)
    const { shapeFlag } = root
    if (keys.length) {
      if (shapeFlag & (ShapeFlags.ELEMENT | ShapeFlags.COMPONENT)) {
        // 单元素或单组件根节点：允许自动透传属性
        if (propsOptions && keys.some(isModelListener)) {
          // 如果 v-model 监听器（如 onUpdate:modelValue）有对应的已声明 prop，则表示组件自行处理 v-model，不应继续向下透传
          fallthroughAttrs = filterModelListeners(
            fallthroughAttrs,
            propsOptions,
          )
        }
        // 克隆根节点并合并透传属性（mergeRef=false, cloneTransition=true）
        root = cloneVNode(root, fallthroughAttrs, false, true)
      } else if (__DEV__ && !accessedAttrs && root.type !== Comment) {
        // 根节点为 Fragment / Text 且模板未手动使用 $attrs：开发环境拆分普通属性与事件监听器分别发出警告
        const allAttrs = Object.keys(attrs)
        const eventAttrs: string[] = []
        const extraAttrs: string[] = []
        for (let i = 0, l = allAttrs.length; i < l; i++) {
          const key = allAttrs[i]
          if (isOn(key)) {
            // 忽略 v-model 处理程序，当它们无法传递时
            if (!isModelListener(key)) {
              // 移除 `on`，并将第一个字母小写以准确反映事件大小写
              eventAttrs.push(key[2].toLowerCase() + key.slice(3))
            }
          } else {
            extraAttrs.push(key)
          }
        }
        if (extraAttrs.length) {
          warn(
            `Extraneous non-props attributes (` +
              `${extraAttrs.join(', ')}) ` +
              `were passed to component but could not be automatically inherited ` +
              `because component renders fragment or text root nodes.`,
          )
        }
        if (eventAttrs.length) {
          warn(
            `Extraneous non-emits event listeners (` +
              `${eventAttrs.join(', ')}) ` +
              `were passed to component but could not be automatically inherited ` +
              `because component renders fragment or text root nodes. ` +
              `If the listener is intended to be a component custom event listener only, ` +
              `declare it using the "emits" option.`,
          )
        }
      }
    }
  }

  // Vue 2 兼容模式：即使设置了 inheritAttrs: false，仍保留将 class 和 style 透传到根节点的行为
  if (
    __COMPAT__ &&
    isCompatEnabled(DeprecationTypes.INSTANCE_ATTRS_CLASS_STYLE, instance) &&
    vnode.shapeFlag & ShapeFlags.STATEFUL_COMPONENT &&
    root.shapeFlag & (ShapeFlags.ELEMENT | ShapeFlags.COMPONENT)
  ) {
    const { class: cls, style } = vnode.props || {}
    if (cls || style) {
      if (__DEV__ && inheritAttrs === false) {
        warnDeprecation(
          DeprecationTypes.INSTANCE_ATTRS_CLASS_STYLE,
          instance,
          getComponentName(instance.type),
        )
      }
      root = cloneVNode(
        root,
        {
          class: cls,
          style: style,
        },
        false,
        true,
      )
    }
  }

  // 4. 继承运行时指令（如写在组件标签上的 <MyComp v-focus />，需下沉到实际渲染的根元素上）
  if (vnode.dirs) {
    if (__DEV__ && !isElementRoot(root)) {
      warn(
        `Runtime directive used on component with non-element root node. ` +
          `The directives will not function as intended.`,
      )
    }
    // 修改 dirs 前必须先克隆，避免直接污染被静态提升（hoisted）复用的 VNode
    root = cloneVNode(root, null, false, true)
    root.dirs = root.dirs ? root.dirs.concat(vnode.dirs) : vnode.dirs
  }
  // 5. 继承 <Transition> 过渡钩子（当组件位于 <Transition> 内部时，动画实际作用在其根元素上）
  if (vnode.transition) {
    if (__DEV__ && !isElementRoot(root)) {
      warn(
        `Component inside <Transition> renders non-element root node ` +
          `that cannot be animated.`,
      )
    }
    root.transition = vnode.transition
  }

  // 若前面通过 DEV_ROOT_FRAGMENT 拆出了内部单根，将更新后的 root 写回外层 Fragment；否则直接替换 result
  if (__DEV__ && setRoot) {
    setRoot(root)
  } else {
    result = root
  }

  // 恢复外层（父组件）的渲染实例上下文
  setCurrentRenderingInstance(prev)
  return result
}


/**
 * dev only
 * In dev mode, template root level comments are rendered, which turns the
 * template into a fragment root, but we need to locate the single element
 * root for attrs and scope id processing.
 */
const getChildRoot = (vnode: VNode): [VNode, SetRootFn] => {
  const rawChildren = vnode.children as VNodeArrayChildren
  const dynamicChildren = vnode.dynamicChildren
  const childRoot = filterSingleRoot(rawChildren, false)
  if (!childRoot) {
    return [vnode, undefined]
  } else if (
    __DEV__ &&
    childRoot.patchFlag > 0 &&
    childRoot.patchFlag & PatchFlags.DEV_ROOT_FRAGMENT
  ) {
    return getChildRoot(childRoot)
  }

  const index = rawChildren.indexOf(childRoot)
  const dynamicIndex = dynamicChildren ? dynamicChildren.indexOf(childRoot) : -1
  const setRoot: SetRootFn = (updatedRoot: VNode) => {
    rawChildren[index] = updatedRoot
    if (dynamicChildren) {
      if (dynamicIndex > -1) {
        dynamicChildren[dynamicIndex] = updatedRoot
      } else if (updatedRoot.patchFlag > 0) {
        vnode.dynamicChildren = [...dynamicChildren, updatedRoot]
      }
    }
  }
  return [normalizeVNode(childRoot), setRoot]
}

export function filterSingleRoot(
  children: VNodeArrayChildren,
  recurse = true,
): VNode | undefined {
  let singleRoot
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (isVNode(child)) {
      // ignore user comment
      if (child.type !== Comment || child.children === 'v-if') {
        if (singleRoot) {
          // has more than 1 non-comment child, return now
          return
        } else {
          singleRoot = child
          if (
            __DEV__ &&
            recurse &&
            singleRoot.patchFlag > 0 &&
            singleRoot.patchFlag & PatchFlags.DEV_ROOT_FRAGMENT
          ) {
            return filterSingleRoot(singleRoot.children as VNodeArrayChildren)
          }
        }
      }
    } else {
      return
    }
  }
  return singleRoot
}

const getFunctionalFallthrough = (attrs: Data): Data | undefined => {
  let res: Data | undefined
  for (const key in attrs) {
    if (key === 'class' || key === 'style' || isOn(key)) {
      ;(res || (res = {}))[key] = attrs[key]
    }
  }
  return res
}

const filterModelListeners = (attrs: Data, props: NormalizedProps): Data => {
  const res: Data = {}
  for (const key in attrs) {
    if (!isModelListener(key) || !(key.slice(9) in props)) {
      res[key] = attrs[key]
    }
  }
  return res
}

const isElementRoot = (vnode: VNode) => {
  return (
    vnode.shapeFlag & (ShapeFlags.COMPONENT | ShapeFlags.ELEMENT) ||
    vnode.type === Comment // potential v-if branch switch
  )
}

/**
 * 判断父组件重渲染时，当前子组件是否需要跟着更新。
 * 返回 true 表示需要触发子组件更新；返回 false 表示可跳过本次渲染（仅复用旧 DOM 并更新 vnode 引用）。
 *
 * @param prevVNode 旧的组件 VNode
 * @param nextVNode 新的组件 VNode
 * @param optimized 是否处于模板编译的优化模式
 */
export function shouldUpdateComponent(
  prevVNode: VNode,
  nextVNode: VNode,
  optimized?: boolean,
): boolean {
  const { props: prevProps, children: prevChildren, component } = prevVNode
  const { props: nextProps, children: nextChildren, patchFlag } = nextVNode
  const emits = component!.emitsOptions

  // 开发模式下父组件触发热更新（HMR）且子组件有插槽/子节点：
  // 插槽内容可能已变更，强制子组件一起更新
  if (__DEV__ && (prevChildren || nextChildren) && isHmrUpdating) {
    return true
  }

  // 组件 VNode 上绑定了自定义指令或过渡（transition）时，强制更新以确保对应钩子正常执行
  if (nextVNode.dirs || nextVNode.transition) {
    return true
  }

  // 优化模式快路径（patchFlag >= 0，排除 BAIL(-2) / HOISTED(-1) 等负值标记）
  if (optimized && patchFlag >= 0) {
    if (patchFlag & PatchFlags.DYNAMIC_SLOTS) {
      // 存在动态插槽（如 v-for / v-if 包裹的插槽或动态插槽名），内容可能变化，必须更新
      return true
    }
    if (patchFlag & PatchFlags.FULL_PROPS) {
      // 存在动态 key 的 props（如 v-bind="obj" 或 :[key]="val"），需全量比对 props
      if (!prevProps) {
        return !!nextProps
      }
      // 存在 FULL_PROPS 标记时，nextProps 必然非空
      return hasPropsChanged(prevProps, nextProps!, emits)
    } else if (patchFlag & PatchFlags.PROPS) {
      // 仅存在已知的动态 props：只需按 dynamicProps 列表定向比对
      const dynamicProps = nextVNode.dynamicProps!
      for (let i = 0; i < dynamicProps.length; i++) {
        const key = dynamicProps[i]
        // 值发生变化且不是 emits 声明的事件监听器时，才需要触发子组件重渲染
        // （事件监听函数每次渲染可能是新引用，但调用 emit 时直接读取最新 vnode.props，无需重渲染子组件）
        if (
          nextProps![key] !== prevProps![key] &&
          !isEmitListener(emits, key)
        ) {
          return true
        }
      }
    }
  } else {
    // 非优化模式慢路径（手写 render/h 函数或退出优化时走这里）
    // 无法确定插槽内容是否稳定，只要存在子节点且未显式标记 $stable，就强制更新
    if (prevChildren || nextChildren) {
      if (!nextChildren || !(nextChildren as any).$stable) {
        return true
      }
    }
    // props 引用相同（包含同为 null），无需更新
    if (prevProps === nextProps) {
      return false
    }
    // 旧 props 为空时，新 props 非空才需要更新
    if (!prevProps) {
      return !!nextProps
    }
    // 旧 props 非空而新 props 为空，需要更新
    if (!nextProps) {
      return true
    }
    // 新旧 props 均存在，全量逐项比对（同样忽略 emits 事件监听器）
    return hasPropsChanged(prevProps, nextProps, emits)
  }

  return false
}

function hasPropsChanged(
  prevProps: Data,
  nextProps: Data,
  emitsOptions: ComponentInternalInstance['emitsOptions'],
): boolean {
  const nextKeys = Object.keys(nextProps)
  if (nextKeys.length !== Object.keys(prevProps).length) {
    return true
  }
  for (let i = 0; i < nextKeys.length; i++) {
    const key = nextKeys[i]
    if (
      nextProps[key] !== prevProps[key] &&
      !isEmitListener(emitsOptions, key)
    ) {
      return true
    }
  }
  return false
}

/**
 * 向上同步更新高阶组件（HOC）的宿主 DOM 引用（`vnode.el`）。
 *
 * 触发场景：当前组件自身状态变化触发更新（父组件未重渲染），且当前组件的根 DOM 节点发生替换（如 `v-if` 切换根标签）。
 * 如果父组件是一个 HOC（其 `subTree` 根节点直接就是当前子组件的 `vnode`），
 * 那么父组件（以及更外层连续嵌套的 HOC）的 `vnode.el` 仍指向已被卸载的旧 DOM，必须沿父链逐层更新为新的 `el`。
 *
 * @param instance 当前发生根节点更新的组件实例（解构出 `vnode` 与 `parent`）
 * @param el       更新后最新的真实根 DOM 节点
 */
export function updateHOCHostEl(
  { vnode, parent }: ComponentInternalInstance,
  el: typeof vnode.el, // HostNode
) {
  while (parent) {
    const root = parent.subTree
    // 若父组件渲染的根节点是 Suspense，且当前组件正好是其激活分支，则同步更新 Suspense VNode 的 el
    if (root.suspense && root.suspense.activeBranch === vnode) {
      root.el = vnode.el
    }
    // 父组件的 subTree 直接就是当前组件 VNode（说明 parent 是 HOC）：
    if (root === vnode) {
      // 将父组件 VNode 的 el 更新为新 DOM，并继续向上检查外层是否仍为 HOC
      ;(vnode = parent.vnode).el = el
      parent = parent.parent
    } else {
      // 父组件自身有外层包裹元素（如 <div>），其 el 不受内部子组件换根影响，终止冒泡
      break
    }
  }
}
