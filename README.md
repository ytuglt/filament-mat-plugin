# Filament Material (.mat) Language Support

这是一个用于 **Google Filament** `*.mat` Material 文件的 VSCode 扩展（本地工程模板）。

## 功能（当前版本）

- TextMate 语法高亮
- 基础 snippets
- 基于 LSP 的：
  - 自动补全（关键字 / 内置类型 / parameters 中定义的变量名）
  - Hover（关键字 / 内置类型 / 参数）
  - Go to Definition（跳转到 parameters 定义）
  - Go to Definition（跳转到本文件内自定义 GLSL 函数定义）
  - Outline（文档符号：blocks + parameters）
  - 语法/规范诊断（基于 Filament Materials 文档的 JSONish 语法）：
    - 必须存在 `material { ... }`
    - 花括号不匹配、块注释未闭合
    - `material` 块属性名合法性（未知属性 Warning）
    - 属性枚举值校验（如 `shadingModel` / `blending` / `culling` / `vertexDomain` / `interpolation` 等）
    - `requires` / `variantFilter` 数组条目校验
    - `parameters : [ { type, name, ... } ]` 参数对象：重复 name、非法 name、未知 type 等
  - 函数区分：内置函数 vs 自定义函数（补全 detail / hover 区分）
  - 更细粒度高亮（依赖主题配色）：
    - Filament 参数类型（bool2/float3/sampler2d...） vs GLSL 内置类型（vec4/mat4...）
    - `struct` 自定义类型名
    - 函数定义名 vs 函数调用名
    - 内置函数名（prepareMaterial/getUV0...）

## 开发与运行

1. 安装依赖

```bash
npm install
```

2. 编译

```bash
npm run compile
```

3. 按 F5 启动 **Extension Development Host**，打开一个 `*.mat` 文件即可测试。

## 发布到 Marketplace（官方插件商店）

> 发布前请先把 `package.json` 里的占位符替换成你自己的：
> - `publisher`: 你的 Publisher ID（不是展示名）
> - `repository.url` / `homepage` / `bugs.url`: 你的仓库地址

1) 创建 Publisher
- https://marketplace.visualstudio.com/manage

2) 创建 Azure DevOps PAT（Marketplace → Manage）
- https://dev.azure.com/ → Personal access tokens

3) 登录
```bash
npm run login
```

4) 发布（首次/日常发布）
```bash
npm run publish
```

5) 自动 bump 版本并发布
```bash
npm run publish:patch
```

## 说明

- `.mat` 可能与 MATLAB 扩展冲突，本扩展通过 `firstLine: /^\s*material\s*\{/` 提高自动识别率。
- 关键字/内置类型/属性/枚举值主要参考： https://jerkwin.github.io/filamentcn/Materials.md.html
