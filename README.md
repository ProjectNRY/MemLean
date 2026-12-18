<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/banner-zh-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/banner-zh-light.svg" />
    <img src="./docs/assets/banner-zh-light.svg" alt="MemLean — 记忆形式化，命题结构化" width="100%" />
  </picture>

  <p>
    <a href="paper/MemLean_zh.pdf">中文论文</a> ·
    <a href="paper/MemLean_en.pdf">English paper</a> ·
    <a href="DESIGN.md">设计文档</a> ·
    <a href="skills/memlean/SKILL.md">SKILL.md</a>
  </p>
</div>

---

## 构建

安装 Node.js 24+ 和 [Lean 4.36.0](lean-toolchain)，在仓库根目录运行

```sh
npm ci
npm run build
```
