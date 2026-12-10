# Modern UI & Motion Design Reference Library

**版本：** 1.0\
**用途：** 可复用的设计参考库，供 Coding Agent 在开发网站、Web App、AI
产品、Personal Agent、Dashboard、Landing Page 和创意网页时选型与执行。

------------------------------------------------------------------------

## 如何使用这份参考库

这份资料不是要求每个项目同时采用所有风格，而是一个可组合的设计语言目录。

先区分五个层次：

-   **Visual Style（视觉风格）**：Minimalism、Neo-Brutalism、Organic UI
    等。
-   **Layout Pattern（布局模式）**：Bento Grid、Editorial Grid 等。
-   **Surface Treatment（表面材质）**：Glass、Clay、Paper、Soft Surface
    等。
-   **Theme（主题）**：Light、Dark、Monochrome 等。
-   **Motion Style（动效风格）**：Spring、Ambient、Cinematic、Snappy
    等。

推荐组合公式：

> **Design Direction = Foundation + Visual Expression + Surface
> Treatment + Layout + Motion Language**

通常选择一种基础风格、一种表达风格、一种表面语言，再搭配一种布局模式和一套动效语言。避免把过多风格堆叠在同一个项目中。

------------------------------------------------------------------------

# PART I --- UI DESIGN STYLE LIBRARY

## 01. Functional & Structural Styles

用于建立清晰的信息层级、布局和功能体验。

### 1. Minimalism --- 极简主义

**Visual Keywords：** Whitespace、Simplicity、Clarity、Restraint

**核心特征** - 大面积留白。 - 精简配色，通常 1--3 个主色。 -
清晰的字体层级。 - 减少装饰性边框和阴影。 - 一个页面只突出少数核心信息。

**Guidelines** - 将留白作为主要布局元素。 - 建立清晰的视觉层级。 -
组件保持简单且有明确目的。 - 用字体和间距代替过多装饰。 -
减少视觉噪音和不必要的卡片。 - 交互保持克制、可预测。

**适用：** SaaS、个人工具、知识管理、AI 产品、企业网站。\
**注意：** 极简不等于信息不足，也不要让界面失去品牌个性。

### 2. Swiss / International Typographic Style --- 瑞士国际主义

**Visual Keywords：** Grid、Typography、Alignment、Geometry

**核心特征** - 严格网格系统。 - 强调非对称布局。 - 无衬线字体。 -
清晰的排版层级。 - 重视对齐与间距。

**Guidelines** - 使用一致的网格系统。 - 组件对齐到共享布局列。 -
用字体建立层级。 - 优先使用几何结构，而不是装饰。 -
保持间距和基线对齐的一致性。 - 有意识地使用非对称布局。

**适用：** 科技品牌、研究网站、开发者工具、专业服务、企业产品。\
**注意：** 不要让所有页面完全相同，避免过度机械化。

### 3. Flat Design / Flat 2.0 --- 扁平化设计

**Visual Keywords：** Solid Color、Geometric、Clean、Functional

**核心特征** - 平面色块。 - 简洁图标。 - 减少材质模拟。 -
明确的颜色层级。 - 弱化装饰性阴影。

**Guidelines** - 使用纯色表面。 - 优先使用简单几何图标。 -
通过对比和间距建立层级。 - 只有在表达层级时才使用阴影。 -
让交互元素容易识别。 - 保持足够的颜色对比度。

**适用：** 后台系统、数据工具、移动应用、功能型网站。\
**注意：** 不要过度扁平化，以至于无法区分按钮、内容和交互区域。

### 4. Modern SaaS / Product UI --- 现代产品界面

**Visual Keywords：** Precision、Neutral、Structured、Consistent

**核心特征** - 中性色背景。 - 细边框和轻阴影。 - 统一组件系统。 -
信息密度适中。 - 重视交互一致性。

**Guidelines** - 围绕可复用组件和 Design Tokens 构建。 -
统一间距、字体和组件尺寸。 - 让导航和交互可预测。 -
使用轻量层级和边框。 - 功能优先于装饰效果。 -
完整设计空状态、加载、错误和成功状态。

**适用：** 企业软件、AI Agent、开发者平台、工作流工具。\
**注意：** 不要直接使用默认 SaaS 模板，必须建立自己的品牌识别。

### 5. Bento Grid --- 便当盒布局（Layout Pattern）

**Visual Keywords：** Modular、Cards、Asymmetric Grid、Composition

**核心特征** - 不同尺寸的模块卡片。 - 不对称网格。 - 模块化内容组织。 -
卡片之间保持统一间距。 - 重要内容拥有更大的视觉面积。

**Guidelines** - 使用一致的网格和 Gutter 系统。 -
根据内容重要性调整卡片尺寸。 - 将相关信息放在同一个模块中。 -
每张卡片都要有明确用途。 - 避免卡片内部再无限嵌套卡片。 -
根据屏幕尺寸响应式调整网格。

**适用：** 产品 Landing Page、AI 产品展示、功能介绍、Dashboard。\
**注意：** Bento
是布局模式，不是完整视觉风格；不要把所有内容都装进卡片。

### 6. Editorial / Magazine Design --- 编辑式设计

**Visual Keywords：** Typography、Magazine、Storytelling、Hierarchy

**核心特征** - 大字号标题。 - 衬线字体与无衬线字体组合。 - 多栏布局。 -
大图与文字交错。 - 杂志式排版与留白。

**Guidelines** - 将字体作为主要视觉元素。 - 建立强标题与正文层级。 -
有选择地使用大幅编辑图片。 -
标题可搭配衬线字体，正文使用易读无衬线字体。 -
适当使用引言、章节标记和分隔线。 - 保持舒适的阅读宽度和行高。

**适用：** 品牌故事、研究报告、内容网站、产品发布页、创意工作室。\
**注意：** 不适合直接应用到信息密集型 Dashboard。

### 7. Data-Dense / Command Center --- 数据密集型界面

**Visual Keywords：** Information Density、Monitoring、Precision、Status

**核心特征** - 表格、图表、实时数据。 - 多层级信息。 - 状态指示器。 -
紧凑布局。 - 明确的警告和异常状态。

**Guidelines** - 优先建立信息层级。 - 统一列宽、数据对齐和数字格式。 -
图表颜色必须有明确语义。 - 区分正常、警告和严重状态。 -
提供筛选和渐进式信息展开。 - 避免装饰元素与数据争夺注意力。

**适用：** 数据分析、监控系统、AI Agent 运行中心、金融、运营平台。\
**注意：** 不要为了视觉美观牺牲数据可读性。

### 8. Warm Minimalism / Rounded Minimalism --- 温暖圆润极简

**Visual Keywords：** Warm、Rounded、Soft、Human

**核心特征** - 暖白、米色、自然色。 - 圆润几何形状。 - 轻微阴影。 -
大面积留白。 - 柔和字体与组件。

**Guidelines** - 使用温暖的中性色背景。 - 建立一致的 Radius Scale。 -
优先使用柔和边框，而不是粗描边。 - 使用自然色作为强调色。 -
阴影保持克制。 - 将友好形状与精确排版结合。

**适用：** Personal Agent、AI
助手、生活方式产品、个人效率工具、健康产品。\
**注意：** 不要让所有元素都变成胶囊形，也不要过度降低对比度。

------------------------------------------------------------------------

## 02. Surface & Dimensional Styles

用于定义界面的材质、深度、透明度和空间感。

### 9. Glassmorphism --- 玻璃拟态

**Visual Keywords：** Frosted Glass、Blur、Transparency、Layering

**核心特征** - 半透明背景。 - Background Blur。 - 玻璃质感边框。 -
多层表面。 - 背景颜色透过前景。

**Guidelines** - 只在有意义的浮动控件和覆盖层使用背景模糊。 -
保持足够的文字对比度。 - 用半透明表面表达前景层级。 -
添加轻微边框区分层次。 - 控制背景复杂度。 - 提供纯色表面降级方案。

**适用：** AI 助手、浮动面板、音乐应用、空间界面、品牌展示。\
**注意：** 不要把整个网站都做成透明玻璃卡片。

### 10. Liquid Glass --- 液态玻璃

**Visual Keywords：** Fluid Glass、Translucency、Refraction、Adaptive
Layers

**核心特征** - 动态半透明材质。 - 光线和背景的视觉融合。 -
流动的表面变化。 - 根据交互调整材质表现。

**Guidelines** - 将材质用于有意义的前景控件。 -
保持内容和控件容易区分。 - 使用细微材质过渡。 -
确保不同背景下的可读性。 - 使用适合目标平台的实现方式。

**适用：** 空间计算、现代系统界面、沉浸式交互。\
**注意：** Liquid Glass 不等于简单地给所有卡片添加 `backdrop-filter`。

### 11. Neumorphism / Soft UI --- 新拟态

**Visual Keywords：** Embossed、Extruded、Soft Shadow、Monochrome

**核心特征** - 同色系背景。 - 双向柔和阴影。 - 凸起或凹陷的组件。 -
柔和圆角。

**Guidelines** - 使用一致的光源方向。 - 谨慎组合亮部和暗部阴影。 -
使用细微表面反差。 - 主要用于小型触感控件。 - 清晰呈现激活和禁用状态。

**适用：** 音乐控制器、健身、概念性控制面板。\
**注意：** 低对比度会影响可用性，不建议作为完整产品的主风格。

### 12. Claymorphism --- 黏土拟态

**Visual Keywords：** Puffy、Soft 3D、Playful、Rounded

**核心特征** - 充气般的圆润形状。 - 柔和 3D 阴影。 - 内部高光。 -
明亮的柔和色彩。 - 玩具般的视觉体验。

**Guidelines** - 使用较大的圆角。 - 应用柔和高光和分层阴影。 - 保持 3D
深度一致。 - 使用简单几何形态。 - 主要用于插画、头像和特殊组件。

**适用：** 教育、消费级 AI、儿童产品、游戏化体验。\
**注意：** 避免整个工作界面都像玩具。

### 13. Skeuomorphism / Tactile UI --- 拟物化

**Visual Keywords：** Physical Metaphor、Material、Texture、Tactile

**核心特征** - 模拟真实物品。 - 金属、木材、皮革等材质。 -
物理按钮和旋钮。 - 真实世界交互隐喻。

**Guidelines** - 只在物理隐喻能帮助理解时使用。 -
让控件外观能表达其行为。 - 保持材质和光照一致。 -
有选择地使用真实深度。 - 功能优先于照片级真实感。

**适用：** 音乐软件、专业仪器、模拟器、硬件控制平台。\
**注意：** 避免无意义地模拟现实世界的每一个细节。

### 14. Paper / E-Ink / Analog UI --- 纸张与模拟质感

**Visual Keywords：** Paper、Grain、Matte、Reading、Analog

**核心特征** - 米白色和纸张色。 - 轻微颗粒纹理。 - 低饱和配色。 -
阅读型排版。 - 轻量物理层次。

**Guidelines** - 使用暖色背景和哑光表面。 - 纹理要细微，避免过量噪点。 -
使用清晰字体和舒适行距。 - 表面层级保持低调。 - 交互保持安静。

**适用：** 数字笔记、知识库、个人工作空间、阅读应用。\
**注意：** 纹理不能影响文本对比度和页面性能。

### 15. Spatial / Layered UI --- 空间层次设计

**Visual Keywords：** Depth、Z-axis、Spatial、Overlapping、3D

**核心特征** - 不同深度的 UI 层。 - 浮动面板。 - 前景与背景分离。 -
空间关系与视线引导。

**Guidelines** - 用深度建立层级。 - 保持主要交互表面清晰。 -
阴影和缩放规则保持一致。 - 避免过度视差。 - 保持导航和焦点行为可预测。 -
优化 3D 渲染性能。

**适用：** 多智能体空间、3D 产品展示、空间计算、复杂工作台。\
**注意：** 空间感必须服务于信息结构，不能只是装饰。

------------------------------------------------------------------------

## 03. Expressive & Brand Styles

用于建立独特的品牌性格和视觉识别。

### 16. Brutalism --- 粗野主义

**Visual Keywords：** Raw、Unpolished、Stark、Experimental

**核心特征** - 原始网页结构。 - 强烈对比。 - 不对称布局。 -
直接的字体表达。 - 弱化传统装饰。

**Guidelines** - 保留可见的结构。 - 使用大胆字体。 - 减少装饰。 -
有意识地使用非对称构图。 - 允许部分原始视觉元素存在。

**适用：** 实验性网站、艺术作品、独立设计师网站。\
**注意：** 原始不等于混乱，基本导航和可读性仍然重要。

### 17. Neo-Brutalism --- 新粗野主义

**Visual Keywords：** Hard Shadow、Bold Border、Saturated Color、Playful

**核心特征** - 2--4px 粗黑边框。 - 无模糊硬阴影。 - 鲜艳色块。 -
超粗字体。 - 几何卡片和按钮。

**Guidelines** - 使用一致的黑色描边。 - 优先使用硬偏移阴影。 -
选择有限但高对比的色盘。 - 用粗字体突出重要内容。 -
按钮要有物理按压感。 - 将趣味元素与清晰布局结合。

**适用：** 独立开发者产品、AI Demo、Creator Tools、游戏化工具。\
**注意：** 在金融、医疗等高信任场景中避免过度使用。

### 18. Bauhaus / Geometric --- 包豪斯与几何主义

**Visual Keywords：** Geometry、Primary Colors、Structure、Function

**核心特征** - 圆形、方形、三角形。 - 几何网格。 - 原色与黑白。 -
强调形式与功能。

**Guidelines** - 使用基础几何元素构建布局。 - 有选择地使用原色。 -
建立强几何对齐关系。 - 保持视觉层级简单。 - 让结构决定装饰。

**适用：** 设计工具、教育产品、创意科技、品牌展示。\
**注意：** 不要为了几何效果牺牲内容组织。

### 19. Organic / Biophilic Design --- 有机与自然主义

**Visual Keywords：** Natural、Organic Shapes、Earthy、Flowing

**核心特征** - 自然形态。 - 不规则曲线。 - 大地色与植物色。 -
柔和表面。 - 自然材质。

**Guidelines** - 使用大地色和低饱和自然色。 - 有选择地加入有机形状。 -
使用自然的视觉过渡。 - 用不规则形态增加个性。 - 保持信息层级有序。

**适用：** AI Personal Agent、健康、生活方式、环保、社区产品。\
**注意：** 有机形态是视觉表达，不代表界面可以没有结构。

### 20. Playful / Memphis / Whimsical --- 趣味与孟菲斯风格

**Visual Keywords：** Playful、Colorful、Geometric、Expressive

**核心特征** - 明亮配色。 - 几何装饰。 - 手绘元素。 - 不规则形状。 -
贴纸式图形。

**Guidelines** - 使用受控的色彩体系。 - 组合几何与手绘元素。 -
将趣味装饰放在非关键工作流中。 - 建立明确的主要视觉焦点。 -
插画应该辅助内容。

**适用：** 教育、消费级 AI、创意产品、社区、儿童产品。\
**注意：** 不要让装饰元素干扰主要任务。

### 21. Maximalism / Collage --- 极繁与拼贴

**Visual Keywords：** Layering、Dense、Mixed Media、Bold

**核心特征** - 高密度视觉元素。 - 图片和文字拼贴。 - 多种字体与材质。 -
强烈色彩对比。 - 不规则构图。

**Guidelines** - 即使视觉密度高，也要建立强层级。 - 设置主导视觉焦点。 -
限制互相竞争的字体数量。 - 有意识地组织图层。 - 内容组之间保留足够留白。

**适用：** 创意机构、时尚、文化、艺术、品牌 Campaign。\
**注意：** 不适合需要快速扫描大量信息的复杂工具。

### 22. Retro-Futurism / Y2K / Vaporwave --- 复古未来主义

**Visual Keywords：** Chrome、Metallic、Nostalgia、Holographic

**核心特征** - 金属质感。 - 全息渐变。 - 复古计算机元素。 -
早期互联网视觉。 - 未来主义排版。

**Guidelines** - 有目的地使用怀旧视觉符号。 -
将金属或全息元素与克制布局结合。 - 使用有辨识度的展示字体。 -
保持正文可读性。 - 将复古装饰作为强调元素。

**适用：** 音乐、潮流、创意科技、游戏、年轻消费品牌。\
**注意：** 避免过度依赖金属渐变和装饰图形。

### 23. Cyberpunk / Terminal / HUD --- 赛博朋克与终端风格

**Visual Keywords：** Dark、Neon、Monospace、Technical

**核心特征** - 深色背景。 - 荧光色强调。 - 等宽字体。 - 网格和扫描线。 -
终端与仪表盘元素。

**Guidelines** - 使用深色背景和受控强调色。 -
用等宽字体展示技术元数据。 - 将信息组织为清晰面板。 -
霓虹色只用于有意义的状态。 - 让日志、系统状态和遥测信息易于扫描。

**适用：** 开发者工具、网络安全、AI 基础设施、游戏、监控系统。\
**注意：** 避免大面积发光和低对比度文字。

### 24. Pixel Art / Retro Arcade --- 像素与复古街机

**Visual Keywords：** Pixel、Scoreboard、8-bit、Arcade

**核心特征** - 像素图形。 - 复古游戏界面。 - 记分板。 - 阶梯式图形。 -
有限色彩。

**Guidelines** - 使用一致的像素网格。 - 保持位图字体可读。 -
使用有限色盘。 - 让分数和进度清晰可见。 - 将游戏反馈与功能控件结合。

**适用：** 游戏、Benchmark、模型对战、排行榜、实验性产品。\
**注意：** 不要把高密度操作界面全部像素化。

### 25. Quiet Luxury --- 静奢主义

**Visual Keywords：** Refined、Restrained、Elegant、Premium

**核心特征** - 低饱和配色。 - 精致排版。 - 大面积留白。 - 高质量摄影。 -
细节和材质表达。

**Guidelines** - 使用克制色盘。 - 优先考虑字体与图片。 -
减少装饰效果。 - 使用充足留白。 - 保持高质量视觉一致性。

**适用：** 高端品牌、专业服务、精品电商、设计机构。\
**注意：** 不要把低对比度误认为高级感。

### 26. Soft Industrial --- 柔性工业主义

**Visual Keywords：** Precision、Tactile、Rounded Geometry、Instrument

**核心特征** - 工业产品设计语言。 - 功能性标签。 - 精密细线。 -
圆润几何结构。 - 物理按钮与状态指示。

**Guidelines** - 使用一致的几何和对齐规则。 -
将柔和形状与精确排版结合。 - 使用功能性标签和技术元数据。 -
让交互组件具有触感。 - 使用克制的颜色和材质。

**适用：** 数字员工、AI Agent、自动化平台、硬件控制工具。\
**注意：** 不要让界面过于复杂，保留轻松的使用体验。

------------------------------------------------------------------------

# PART II --- MOTION DESIGN STYLE LIBRARY

## 01. Functional & Interaction Motion

用于提高交互反馈、可理解性和操作效率。

### 1. Minimal / Functional Motion --- 极简功能动效

**Motion Keywords：** Subtle、Fast、Purposeful、Invisible

**运动特征** - 微小位移。 - 轻量 Fade。 - 颜色变化。 - 简洁的状态切换。

**Guidelines** - 只有在动效能改善理解时才使用。 - 使用较短时长。 -
优先使用 opacity 和小幅 transform。 - 避免不必要的缩放、旋转和弹跳。 -
高频交互应几乎即时响应。

**适用：** SaaS、Dashboard、工作工具、企业软件。

### 2. Snappy Motion --- 敏捷动效

**Motion Keywords：** Responsive、Crisp、Immediate、Direct

**运动特征** - 快速启动。 - 快速停止。 - 清晰的按压反馈。 -
干脆的状态切换。

**Guidelines** - 立即反馈用户输入。 - 使用短时长 Ease Out。 -
避免人为延迟。 - Hover 和 Press 要快速响应。 -
离场动画通常比入场动画更快。

**适用：** 开发者工具、效率软件、操作密集型界面。

### 3. Spring / Physics Motion --- 弹簧物理动效

**Motion Keywords：** Spring、Momentum、Inertia、Natural

**运动特征** - 弹性回弹。 - 物理惯性。 - 拖拽跟随。 - 自然停止。

**Guidelines** - 在物理行为有意义时使用 Spring。 -
根据组件重量调整刚度和阻尼。 - 控制过冲幅度。 - 支持中断和手势交互。 -
不要让每个组件都使用 Spring。

**适用：** 移动应用、拖拽、浮动面板、Agent Avatar、交互组件。

### 4. Tactile / Physical Motion --- 触感动效

**Motion Keywords：** Press、Release、Elevation、Feedback

**运动特征** - 按压下沉。 - 释放回弹。 - 阴影深度变化。 - 组件轻微形变。

**Guidelines** - 按压反馈必须即时。 - 使用小幅位移或缩放。 -
协调阴影与位置变化。 - 动效应符合物理隐喻。 - 保持交互状态一致。

**适用：** Neo-Brutalism、Soft Industrial、按钮、卡片、实体感控件。

------------------------------------------------------------------------

## 02. Organic & Ambient Motion

用于塑造自然感、生命感和情绪体验。

### 5. Fluid / Morphing Motion --- 流体形变动效

**Motion Keywords：** Fluid、Morphing、Organic、Continuous

**运动特征** - 形状变形。 - Blob Morphing。 - SVG Path Morphing。 -
连续流动。 - 柔和颜色变化。

**Guidelines** - 使用平滑形状插值。 - 保持视觉连续性。 -
让核心元素仍然可识别。 - 不要形变关键文本和控件。 -
复杂流体动效主要用于品牌和特殊交互。

**适用：** AI 产品、创意网站、Agent Identity、品牌展示。

### 6. Ambient / Breathing Motion --- 环境呼吸动效

**Motion Keywords：** Calm、Breathing、Subtle、Continuous

**运动特征** - 缓慢呼吸。 - 微弱漂浮。 - 光线变化。 - 粒子活动。 -
低强度循环。

**Guidelines** - 保持低幅度。 - 使用较长且柔和的循环周期。 -
避免持续吸引注意力。 - 不可见时暂停不必要的动画。 -
不要用循环动画假装任务正在推进。 - 尊重 reduced-motion 设置。

**适用：** AI Agent、AI Companion、健康、冥想、环境智能。

### 7. Soft Spring / Organic Motion --- 柔和弹性动效

**Motion Keywords：** Gentle、Soft、Relaxed、Friendly

**运动特征** - 柔和弹簧。 - 轻微缓动。 - 自然进入和退出。 - 低幅度缩放。

**Guidelines** - 使用柔和缓动和受控过冲。 - 避免夸张弹跳。 -
运动幅度应与元素尺寸成比例。 - 让运动自然收敛。 - 相似组件保持一致。

**适用：** Rounded Minimalism、Organic UI、个人工具、消费级 AI。

------------------------------------------------------------------------

## 03. Choreography & Storytelling Motion

用于页面叙事、视觉引导和品牌表达。

### 8. Staggered / Choreographed Motion --- 交错编排动效

**Motion Keywords：** Sequence、Rhythm、Hierarchy、Stagger

**运动特征** - 元素依次进入。 - 有节奏的延迟。 - 分层级展示。 -
视觉焦点转移。

**Guidelines** - 定义明确的动画顺序。 - 最重要的元素优先出现。 -
使用较短的 Stagger 间隔。 - 避免每个元素都独立动画。 -
控制整体入场时间。

**适用：** Landing Page、Dashboard 初次加载、Onboarding、产品介绍。

### 9. Cinematic Motion --- 电影感动效

**Motion Keywords：** Cinematic、Reveal、Scale、Depth

**运动特征** - 镜头推进。 - 景深变化。 - 大范围 Reveal。 - 场景切换。 -
叙事性转场。

**Guidelines** - 用动效支持故事叙述。 - 建立明确视觉焦点。 -
有选择地使用大幅运动。 - 将转场与内容节奏协调。 -
让交互流程保持用户控制。

**适用：** 品牌官网、产品发布、Hero Section、创意网站。

### 10. Scroll-driven / Parallax Motion --- 滚动叙事动效

**Motion Keywords：** Scroll、Parallax、Pinning、Narrative

**运动特征** - 根据滚动位置变化。 - 视差。 - Sticky Section。 -
逐步揭示内容。 - 页面空间变化。

**Guidelines** - 将运动绑定到有意义的内容进度。 - 不要劫持原生滚动。 -
滚动关联运动保持克制。 - 为移动端提供简化体验。 - 尊重 reduced-motion
设置。 - 确保没有动画时内容仍然可访问。

**适用：** 产品故事、品牌叙事、产品功能展示、专题页面。

### 11. Kinetic Typography --- 动态字体

**Motion Keywords：** Typography、Reveal、Letter、Rhythm

**运动特征** - 文字逐字出现。 - 字体形变。 - 字距变化。 - 字体移动。 -
滚动触发文字动画。

**Guidelines** - 将字体作为视觉焦点。 - 保持重要内容可读。 -
避免过长的文字动画。 - 保证语义文本可访问。 - 主要用于标题和品牌时刻。

**适用：** 品牌网站、创意机构、Landing Page、产品发布。

------------------------------------------------------------------------

## 04. Technical & Expressive Motion

用于技术产品、数据展示和特殊视觉效果。

### 12. Data-driven / Real-time Motion --- 实时数据动效

**Motion Keywords：** Live、Reactive、Streaming、Dynamic

**运动特征** - 数据变化。 - 实时图表。 - 数字滚动。 - 状态脉冲。 -
进度反馈。

**Guidelines** - 只动画化真实的数据变化。 - 保持图表可读。 -
高频更新时避免过度运动。 - 重要状态变化必须容易识别。 -
使用稳定视觉参照，避免迷失方向。 - 在动画之外同时提供静态状态信息。

**适用：** AI Agent 执行状态、监控、实时分析、金融 Dashboard。

### 13. Retro / Pixel / Stepped Motion --- 复古阶跃动效

**Motion Keywords：** Steps、Pixel、Arcade、Mechanical

**运动特征** - 阶梯式运动。 - 低帧率视觉。 - 像素变化。 - 机械切换。 -
街机式反馈。

**Guidelines** - 有目的地使用 Steps Easing。 - 保持一致的像素网格。 -
只有符合视觉身份时才使用突变转场。 - 重要交互反馈必须清楚。 -
不要将像素效果应用到所有内容。

**适用：** 游戏、Benchmark、Neo-Brutalism、Retro UI。

### 14. Glitch / Signal Motion --- 故障与信号动效

**Motion Keywords：** Glitch、Distortion、Noise、Signal

**运动特征** - RGB Split。 - 短暂故障。 - 扫描线。 - 画面抖动。 -
数字噪声。

**Guidelines** - 少量使用故障效果。 - 扭曲时间保持短暂。 -
不要只用闪烁表达状态。 - 避免闪烁内容。 - 不要扭曲重要文字和控件。

**适用：** Cyberpunk、科技品牌、实验性网站、游戏。

### 15. Spatial / 3D Motion --- 空间与三维动效

**Motion Keywords：** Depth、Rotation、Perspective、Spatial

**运动特征** - 3D 旋转。 - 空间位移。 - 深度变化。 - 视差。 - 物体交互。

**Guidelines** - 用深度表达空间关系。 - 保持透视一致。 -
避免过度镜头运动。 - 优先考虑性能。 - 重要控件在没有 3D
效果时仍然可用。 - 尊重 reduced-motion 设置。

**适用：** 3D 产品展示、Spatial UI、沉浸式产品、创意科技。

------------------------------------------------------------------------

# PART III --- UNIVERSAL MOTION GUIDELINES

## 1. Motion Design Fundamentals

每个动效至少定义三个属性：

1.  **Duration** --- 动画时长。
2.  **Easing** --- 运动曲线。
3.  **Property** --- 被动画影响的属性。

### Recommended Duration Tokens

以下为适合 Web 产品的初始参考值：

  Token            Duration Use
  ------------ ------------ ---------------------
  Instant           0--70ms 即时状态反馈
  Fast            80--120ms Button Press、Hover
  Short          120--160ms 小型组件反馈
  Normal         160--220ms Dropdown、Tab
  Medium         220--280ms Modal、Toast
  Slow           280--400ms Panel、布局变化
  Expressive     400--800ms 品牌动效、页面揭示
  Ambient             3--8s 低强度循环动画

这些是项目起始
Token，不是所有产品必须遵守的固定标准。时长应根据元素尺寸、移动距离和交互频率调整。

### Recommended Easing

  Easing        Usage
  ------------- ----------------------
  Linear        连续旋转、匀速进度
  Ease In       元素离场、退出
  Ease Out      元素进入、快速响应
  Ease In Out   状态变化、空间过渡
  Spring        拖拽、回弹、物理交互
  Steps         像素、机械、复古效果

### Recommended CSS Tokens

``` css
:root {
  --motion-fast: 120ms;
  --motion-normal: 180ms;
  --motion-medium: 240ms;
  --motion-slow: 350ms;
  --motion-expressive: 600ms;

  --ease-standard:
    cubic-bezier(0.2, 0.8, 0.2, 1);

  --ease-enter:
    cubic-bezier(0, 0.4, 0, 1);

  --ease-exit:
    cubic-bezier(0.6, 0, 0.8, 0.6);

  --ease-smooth:
    cubic-bezier(0.4, 0, 0.2, 1);
}
```

## 2. Motion Performance

-   优先使用 `transform` 和 `opacity`。
-   避免持续动画化 `width`、`height`、`top` 和 `left`。
-   避免不必要的布局重算。
-   避免在连续动画中使用高成本 Blur 和 Filter。
-   保持动画可中断。
-   在低性能移动设备上测试。

## 3. Motion Accessibility

-   尊重 `prefers-reduced-motion`。
-   提供减少动效或静态替代方案。
-   不要只依赖动画传达状态。
-   避免闪烁和快速振荡。
-   避免大幅度持续运动。
-   不要在动画完成前阻止用户交互。

## 4. Motion Choreography

-   定义一个主要视觉焦点。
-   重要元素先于次要元素运动。
-   使用较短的 Stagger 间隔。
-   让相关组件保持同步。
-   离场动画通常比入场动画更快、更克制。
-   不要让所有元素同时动画。

## 5. Motion Quality Checklist

上线前检查：

-   动画是否传达了信息？
-   是否由有意义的动作或状态触发？
-   是否足够快，适合重复交互？
-   是否保留用户上下文？
-   用户能否中断动画？
-   动画性能是否流畅？
-   是否支持 reduced motion？
-   是否符合当前视觉设计语言？

------------------------------------------------------------------------

# PART IV --- UI STYLE × MOTION STYLE COMBINATIONS

  UI Design Style     Recommended Motion
  ------------------- --------------------------------
  Minimalism          Minimal + Snappy
  Swiss Style         Functional + Stagger
  Modern SaaS         Snappy + Subtle Spring
  Bento Grid          Stagger + Layout Transition
  Editorial           Cinematic + Kinetic Typography
  Glassmorphism       Fluid + Subtle Ambient
  Liquid Glass        Fluid + Spatial
  Neumorphism         Tactile + Soft Spring
  Claymorphism        Spring + Squash & Stretch
  Skeuomorphism       Tactile + Physical
  Paper UI            Minimal + Gentle Reveal
  Neo-Brutalism       Tactile + Steps
  Bauhaus             Geometric + Stagger
  Organic UI          Fluid + Ambient
  Playful / Memphis   Bouncy Spring + Kinetic
  Maximalism          Kinetic + Choreographed
  Retro-Futurism      Pixel + Glitch
  Cyberpunk           Glitch + HUD
  Pixel / Arcade      Steps + Arcade Feedback
  Quiet Luxury        Minimal + Cinematic
  Soft Industrial     Tactile + Snappy
  Spatial UI          3D + Spatial Transition

------------------------------------------------------------------------

# PART V --- QUICK STYLE SELECTION MATRIX

  -----------------------------------------------------------------------
  Product Type            UI Direction            Motion Direction
  ----------------------- ----------------------- -----------------------
  SaaS Product            Swiss + Minimal +       Functional + Snappy
                          Modern Product UI       

  Personal Agent          Warm Minimal +          Ambient + Spring
                          Organic + Soft          
                          Industrial              

  AI Chatbot              Minimal + Rounded UI    Minimal + Snappy

  Multi-Agent System      Spatial + Command       State-driven + Spatial
                          Center                  

  Coding Agent            Terminal + Swiss + Dark Snappy + Data-driven
                          UI                      

  AI Research Tool        Editorial + Swiss       Stagger + Minimal

  AI Dashboard            Modern Product UI +     Functional +
                          Data Dense              Data-driven

  AI Benchmark            Neo-Brutalism + Arcade  Steps + Tactile

  Consumer AI             Playful + Rounded       Spring + Ambient
                          Minimalism              

  Wellness App            Organic + Warm          Ambient + Fluid
                          Minimalism              

  Finance App             Minimal + Swiss         Functional + Minimal

  E-commerce              Minimal + Editorial +   Snappy +
                          Product UI              Micro-interactions

  Creative Tool           Maximalism +            Kinetic + Expressive
                          Neo-Brutalism           

  Premium Brand           Quiet Luxury +          Cinematic + Minimal
                          Editorial               

  Gaming                  Retro Arcade +          Pixel + Spring
                          Cyberpunk               

  Landing Page            Editorial + Bento       Cinematic + Stagger
  -----------------------------------------------------------------------

------------------------------------------------------------------------

# PART VI --- PROJECT DESIGN BRIEF TEMPLATE

为新项目选定设计方向时，先填写以下 Brief：

``` yaml
project:
  name: "Project Name"
  type: "AI Product / SaaS / Landing Page / Tool"
  audience: "Target Audience"
  purpose: "Primary User Goal"

design:
  foundation: "Minimalism"
  expression: "Organic UI"
  surface: "Paper / Soft Surface"
  layout: "Bento Grid"
  theme: "Light / Dark"
  personality:
    - Calm
    - Modern
    - Friendly

visual:
  palette: "Warm Neutral"
  typography: "Geist + Editorial Serif"
  radius: "Rounded"
  shadows: "Subtle"
  borders: "Thin"
  density: "Medium"

motion:
  primary: "Minimal Motion"
  secondary: "Spring Motion"
  entrance: "Fade + Subtle Slide"
  interaction: "Snappy"
  ambient: "Optional"

constraints:
  responsive: true
  accessibility: true
  reduced_motion: true
  performance_first: true
```

## Agent Implementation Workflow

1.  理解产品目的和目标用户。
2.  选择一种基础风格。
3.  选择一种表达风格。
4.  选择表面和材质处理方式。
5.  定义布局、字体和颜色 Token。
6.  定义运动语言和时间 Token。
7.  构建可复用设计组件。
8.  实现页面。
9.  检查 Desktop、Tablet 和 Mobile。
10. 检查视觉一致性、交互、无障碍和性能。

### Important Rules

-   不要混合过多视觉风格。
-   不要默认使用通用 SaaS Dashboard 审美。
-   不要无理由使用渐变和玻璃拟态。
-   不要为了装饰而添加动画。
-   不要随机改变圆角、间距或字体。
-   不要为了视觉效果牺牲可读性。
-   不要为了复杂动效牺牲性能。
-   多页面实现前，先建立一致的设计系统。

------------------------------------------------------------------------

# PART VII --- REFERENCE LIBRARY

## UI Design References

  --------------------------------------------------------------------------------------------------------------
  Resource                                                                   Purpose
  -------------------------------------------------------------------------- -----------------------------------
  [A Field Guide to Web                                                      视觉风格示例
  Aesthetics](https://carlomigueldy.github.io/web-aesthetics-field-guide/)   

  [UI Style Guide](https://www.uistyleguide.com/)                            UI 风格目录和演示

  [Dribbble](https://dribbble.com/)                                          视觉灵感

  [Behance](https://www.behance.net/)                                        完整设计项目

  [Mobbin](https://mobbin.com/)                                              真实产品 UI

  [Awwwards](https://www.awwwards.com/)                                      创意网站

  [Godly](https://godly.website/)                                            实验性网页设计

  [Land-book](https://land-book.com/)                                        Landing Page

  [Refero](https://refero.design/)                                           UI 参考
  --------------------------------------------------------------------------------------------------------------

## Official Design Guidelines

  -----------------------------------------------------------------------------------------------------------------
  Design System                                                                 Purpose
  ----------------------------------------------------------------------------- -----------------------------------
  [Apple Human Interface                                                        视觉层级、交互、无障碍
  Guidelines](https://developer.apple.com/design/human-interface-guidelines/)   

  [Material Design 3](https://m3.material.io/)                                  组件、形状、色彩、动效

  [Fluent 2](https://fluent2.microsoft.design/)                                 现代界面设计与动效

  [Atlassian Design](https://atlassian.design/)                                 Design Tokens、Radius、Motion

  [IBM Carbon](https://carbondesignsystem.com/)                                 企业 UI 与 Motion System
  -----------------------------------------------------------------------------------------------------------------

## Motion References

  Resource                                         Purpose
  ------------------------------------------------ -------------------
  [Animations.dev](https://animations.dev/)        动效设计学习
  [Motion.dev](https://motion.dev/)                React 和 Web 动画
  [Motion Examples](https://motion.dev/examples)   交互案例
  [GSAP Showcase](https://gsap.com/showcase/)      高级网页动效
  [Easings.net](https://easings.net/)              缓动曲线
  [UI Labs](https://www.uilabs.dev/)               交互式 UI 实验
  [Hover.dev](https://www.hover.dev/)              创意交互组件
  [Rive](https://rive.app/)                        交互动画和状态机
  [LottieFiles](https://lottiefiles.com/)          矢量动画资源

## Motion Engineering

  Tool              Best For
  ----------------- ----------------------------
  CSS Transitions   基础 UI 交互
  Motion            React UI、Spring、布局过渡
  GSAP              Timeline、Scroll、复杂编排
  React Spring      物理弹簧动画
  Rive              交互角色和状态机
  Lottie            矢量动画
  Three.js          3D 和空间效果
  Remotion          程序化视频和动态图形

------------------------------------------------------------------------

# FINAL DESIGN PRINCIPLE

**A design style is not a decoration preset. It is a coherent system of
visual decisions.**

**A motion style is not an animation library. It is a consistent
language of movement.**

For every new project, choose the right visual personality, define its
rules, and make every component and interaction follow those rules.

The goal is not to make every website look trendy.

The goal is to make every website feel intentionally designed,
recognizable, consistent, and appropriate for its purpose.
