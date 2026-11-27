/**
 * VNode 的位标记：用一个数字同时记录节点类型、子节点类型等特征。
 *
 * 一、<<（左移运算符）的用法
 * 语法：数值 << 移动位数。二进制位向左移动，右侧空出的位补 0。
 * 以下省略高位的 0，用 6 位展示：
 *   1      = 000001 = 1
 *   1 << 0 = 000001 = 1
 *   1 << 1 = 000010 = 2
 *   1 << 2 = 000100 = 4
 *   1 << 3 = 001000 = 8
 *   1 << 4 = 010000 = 16
 * 例如 3 << 2：000011 → 001100，结果为 12。
 * 在这里使用的位数范围内，1 << n 等价于 2 的 n 次方。
 * 注意：JavaScript 对 number 做位运算时使用 32 位有符号整数，移位数只取
 * 低 5 位（即按 32 取模），不能用左移无限生成新标记；1 << 31 会得到负数。
 *
 * 二、为什么每个基础标记都写成 1 << n
 * 这样得到 1、2、4、8……，每个基础标记只有一个二进制位为 1。
 * 不同标记占据不同的位，组合后仍能独立识别。
 * 如果用连续编号，3（二进制 0011）就会与 1、2 的组合混淆。
 *
 * 例如元素节点带文本子节点：
 *   ELEMENT       = 0001
 *   TEXT_CHILDREN = 1000
 *   两者按位或     = 1001
 *
 * 三、组合、判断和移除特征
 * |（按位或）：对应位只要有一个为 1，结果该位就是 1，用于组合特征。
 * &（按位与）：对应位都为 1，结果该位才是 1，用于检查特征。
 * ~（按位取反）：将各位的 0、1 翻转，配合 & 可以清除指定的位。
 *
 * 常见操作（以下为说明用的伪代码，不会执行）：
 * - 添加特征：shapeFlag |= ShapeFlags.TEXT_CHILDREN
 * - 判断特征：if (shapeFlag & ShapeFlags.ELEMENT)（非 0 表示包含）
 * - 移除特征：shapeFlag &= ~ShapeFlags.TEXT_CHILDREN
 *
 * 判断单个特征：
 *   shapeFlag = ELEMENT | TEXT_CHILDREN // 0001 | 1000 = 1001
 *   if ((shapeFlag & ELEMENT) !== 0) {
 *     // 1001 & 0001 = 0001，非 0，说明是元素节点
 *     按元素节点处理()
 *   }
 *   if ((shapeFlag & ARRAY_CHILDREN) !== 0) {
 *     // 01001 & 10000 = 00000，结果为 0，不会进入此分支
 *     按数组子节点处理()
 *   }
 *   // 不能用 shapeFlag === ELEMENT：shapeFlag 还可能同时带有其他特征。
 *   // if 会将 0 转为 false、非 0 转为 true，因此源码常省略 !== 0。
 *
 * 判断是否命中一组特征中的任意一个：
 *   componentMask = STATEFUL_COMPONENT | FUNCTIONAL_COMPONENT
 *   if ((shapeFlag & componentMask) !== 0) {
 *     // 只要包含任意一种组件类型，就按组件处理
 *     按组件处理()
 *   }
 *
 * 判断是否同时具备一组特征中的全部特征：
 *   requiredMask = ELEMENT | TEXT_CHILDREN
 *   if ((shapeFlag & requiredMask) === requiredMask) {
 *     // 掩码中的每个特征位都存在，说明既是元素节点，又带文本子节点
 *     按带文本子节点的元素处理()
 *   }
 *   // & 的优先级低于 ===、!==，显式比较时需要保留上面的括号。
 *
 * 四、这种写法的好处
 * 这种写法的简洁之处：多个特征集中在一个数字中，通过位运算即可组合和查询；
 * 相比直接写 2、4、8 等数值，1 << n 也更直观地表达了每个标记所占的位。
 */
export enum ShapeFlags {
  ELEMENT = 1,
  FUNCTIONAL_COMPONENT = 1 << 1,
  STATEFUL_COMPONENT = 1 << 2,
  TEXT_CHILDREN = 1 << 3,
  ARRAY_CHILDREN = 1 << 4,
  SLOTS_CHILDREN = 1 << 5,
  TELEPORT = 1 << 6,
  SUSPENSE = 1 << 7,
  COMPONENT_SHOULD_KEEP_ALIVE = 1 << 8,
  COMPONENT_KEPT_ALIVE = 1 << 9,
  // 组合掩码：shapeFlag & COMPONENT 非 0，即命中上述任意一种组件类型。
  COMPONENT = ShapeFlags.STATEFUL_COMPONENT | ShapeFlags.FUNCTIONAL_COMPONENT,
}
