# AppFoundry 设计库

从工作台顶栏打开「设计库」，或访问 [本机设计目录](http://127.0.0.1:3847/design-library.html)。目录可按类别筛选，搜索范围包括中英文名称、实操指南、字体名称、网页案例和参考资料。打开样式详情后，可以在当前指南内搜索并跳转到对应章节，或用地址栏中的链接分享该指南。

本库收录 26 项界面风格和 15 项动效。每条指南说明设计宗旨、适用场景、实施方法、中英文字体、网页观察位置和出处。案例标记了正式产品或作品、局部体现与独立演示。涉及旧版界面或易变首页的条目会在观察说明中交代。

[目录数据](catalog.json)保存指南、案例、样式图说明和分镜文字，详情链接使用各条目的稳定 `id`。每张 [样式图](images/) 都由本库的原创 HTML/CSS 画面渲染。动效使用三帧分镜呈现，动态表现可在案例网页上观察。

实际项目生成页面参考图和对照截图实施时，使用 [视觉参考图 Prompt Guide v3](../visual-reference-prompts/APPFOUNDRY.md)。

## 字体约定

每个界面风格有一套产品界面搭配和一套 Landing Page 搭配。动效条目给出示例用字，实际页面沿用自己的排版。产品界面优先通过字号、字重和行高区分标题、正文和控件，按需为数字和代码加等宽字。

Landing Page 的 `<title>` 用于浏览器标签页，首屏主标题用 H1，章节标题用 H2。H1 与 H2 可共用一套标题字族，以字号、字重和行高区分。需要展示字体时，可单独用于首屏 H1，其他标题和正文继续用清晰的阅读字族。选型从实际中文文案及其换行开始，再匹配拉丁字与数字。可直接使用系统字体。回退从左到右选用，字重按中文和英文各自的首选字体标注。使用自定义字体时核对上游授权及实际可用的字重，并测试字体未加载时的排版。用字区分时给页面和局部文本标记实际语言，例如简体中文用 `zh-CN`，英文用 `en`。繁体中文页面使用对应地区的字形版本，并用真实标点、数字和中英混排文案验证换行。图例展示视觉风格，字体推荐与可取得的字体版本以各指南的链接为准。 [W3C 中文排版需求](https://www.w3.org/TR/clreq/) · [MDN 字体回退](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-family)

## 更新指南

编辑 `catalog.json` 中各样式的 `typography`。产品界面使用 `heading`、`body` 与可选的 `utility`，公开落地页使用 `landing.heading`、`landing.body`，仅需要独立首屏字体时填写 `landing.hero`。配对默认共用 `weight`，中文需要不同字重时填写 `zhWeight`。字体的上游链接、字重、回退和授权由 [字体索引](typefaces.json) 统一维护。如有样式图更新，同时更新 `render-samples.mjs` 与 `samples.css` 中相应画面。安装仓库依赖、Playwright Chromium 和 `cwebp` 后，在仓库根目录运行以下命令。

```sh
node docs/design-guidelines/style-library/render-samples.mjs
npm run build
npm run test:e2e
```
