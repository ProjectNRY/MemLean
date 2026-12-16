# 中文维基百科句式样本

[wikipedia.zh.json](wikipedia.zh.json) 的 text 字段节选自中文维基百科贡献者编写的以下版本。按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.zh) 提供。读取简体显示文本，去掉链接标记和片段外的标点。expected 和 review 是 MemLean 为这批样本单独编写的标注。

- [金星](https://zh.wikipedia.org/w/index.php?oldid=95957069)
- [北京](https://zh.wikipedia.org/w/index.php?oldid=96092332)
- [西湖](https://zh.wikipedia.org/w/index.php?oldid=94452475)
- [太阳](https://zh.wikipedia.org/w/index.php?oldid=95738464)
- [地球](https://zh.wikipedia.org/w/index.php?oldid=95770539)
- [水星](https://zh.wikipedia.org/w/index.php?oldid=95997783)
- [苹果（消歧义）](https://zh.wikipedia.org/w/index.php?oldid=95378107)

这是定向开发样本。回归测试给出四份人工拆分，使用修订号和片段序号标识原文，核对嵌套命题、原文追溯、同名异文回滚和未表态时的证据状态。另六份 review 只留作指称和范围讨论，不计入自动解析或拒答率。文本没有作为 CommonLib 先验。扩充语料时应按页面和重定向分组隔离开发集与保留集。
