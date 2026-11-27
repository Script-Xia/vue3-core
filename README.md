# vue3-core（Vue 3 源码阅读与学习仓库）

> 本仓库基于 [vuejs/core](https://github.com/vuejs/core)（`v3.4.33`）构建，**主要用作个人阅读、调试与学习 Vue 3 源码**。

## 学习内容与目录说明

除 Vue 3 官方核心源码（`packages/*`）外，本仓库额外包含个人学习过程中的调试示例与源码书签：

- **响应式系统调试示例**（`packages/reactivity/why/`、`packages/reactivity/why2/`）：涵盖 `reactive`、`ref`、`readonly`、`computed`、依赖嵌套与重新收集、`computed` 结合 `watch` 等场景。
- **运行时与编译流程调试示例**（`packages/vue/why/`、`packages/vue/why2/`）：涵盖渲染流程、无 key / 有 key / Block Diff 算法、`watch`、`watchEffect`、`nextTick`、`keep-alive` 及编译器执行过程。
- **源码阅读书签**（`.vscode/bookmarks.json`）：记录了 `reactivity`、`runtime-core`、`runtime-dom`、`compiler-dom`、`vue`、`shared` 等核心入口与关键函数位置（配合 VS Code Bookmarks 插件使用）。

## 本地调试方式

```bash
# 安装依赖
pnpm install

# 启动开发环境构建（带 sourcemap，便于浏览器断点调试）
pnpm dev
```

---

<details>
<summary>原始 vuejs/core README</summary>

# vuejs/core [![npm](https://img.shields.io/npm/v/vue.svg)](https://www.npmjs.com/package/vue) [![build status](https://github.com/vuejs/core/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vuejs/core/actions/workflows/ci.yml) [![Download](https://img.shields.io/npm/dm/vue)](https://www.npmjs.com/package/vue)

## Getting Started

Please follow the documentation at [vuejs.org](https://vuejs.org/)!

## Sponsors

Vue.js is an MIT-licensed open source project with its ongoing development made possible entirely by the support of these awesome [backers](https://github.com/vuejs/core/blob/main/BACKERS.md). If you'd like to join them, please consider [ sponsoring Vue's development](https://vuejs.org/sponsor/).

<p align="center">
  <h3 align="center">Special Sponsor</h3>
</p>

<p align="center">
  <a target="_blank" href="https://github.com/appwrite/appwrite">
  <img alt="special sponsor appwrite" src="https://sponsors.vuejs.org/images/appwrite.svg" width="300">
  </a>
</p>

<p align="center">
  <a target="_blank" href="https://vuejs.org/sponsor/#current-sponsors">
    <img alt="sponsors" src="https://sponsors.vuejs.org/sponsors.svg?v3">
  </a>
</p>

## Questions

For questions and support please use [the official forum](https://forum.vuejs.org) or [community chat](https://chat.vuejs.org/). The issue list of this repo is **exclusively** for bug reports and feature requests.

## Issues

Please make sure to respect issue requirements and use [the new issue helper](https://new-issue.vuejs.org/) when opening an issue. Issues not conforming to the guidelines may be closed immediately.

## Stay In Touch

- [Twitter](https://twitter.com/vuejs)
- [Blog](https://blog.vuejs.org/)
- [Job Board](https://vuejobs.com/?ref=vuejs)

## Contribution

Please make sure to read the [Contributing Guide](https://github.com/vuejs/core/blob/main/.github/contributing.md) before making a pull request. If you have a Vue-related project/component/tool, add it with a pull request to [this curated list](https://github.com/vuejs/awesome-vue)!

Thank you to all the people who already contributed to Vue!

<a href="https://github.com/vuejs/core/graphs/contributors"><img src="https://opencollective.com/vuejs/contributors.svg?width=890" /></a>

## License

[MIT](https://opensource.org/licenses/MIT)

Copyright (c) 2013-present, Yuxi (Evan) You

</details>
