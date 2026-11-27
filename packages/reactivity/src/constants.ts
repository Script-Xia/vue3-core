// using literal strings instead of numbers so that it's easier to inspect
// debugger events

export enum TrackOpTypes {
  GET = 'get',
  HAS = 'has',
  ITERATE = 'iterate',
}

export enum TriggerOpTypes {
  SET = 'set',
  ADD = 'add',
  DELETE = 'delete',
  CLEAR = 'clear',
}

export enum ReactiveFlags {
  SKIP = '__v_skip', // 跳过响应式
  IS_REACTIVE = '__v_isReactive', // 是否是响应式
  IS_READONLY = '__v_isReadonly', // 是否是只读
  IS_SHALLOW = '__v_isShallow', // 是否是浅响应式
  RAW = '__v_raw', // 原始值
}

// 为computed来设计的枚举类型
export enum DirtyLevels {
  NotDirty = 0, // 不是脏值, 直接使用上次的属性
  QueryingDirty = 1, // 正在查询脏值
  MaybeDirty_ComputedSideEffect = 2, // 有副作用的计算属性的脏值
  MaybeDirty = 3, // 有副作用的脏值
  Dirty = 4, // 脏值, 运行计算属性的effect
}
