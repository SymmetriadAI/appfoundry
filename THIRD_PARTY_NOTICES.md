# Sources, credits, and licenses

The [Apache License 2.0](LICENSE) covers AppFoundry’s original code, documentation, and skills. The author of [Minimal Frontend](skills/minimal-frontend/SKILL.md) contributed the skill and authorized its public distribution with AppFoundry. The skills for style selection, landing pages, web interactions, and motion use AppFoundry’s own guidelines.

## External references

The links below lead to design guidelines and skills maintained by their respective projects. Each project maintains its own source files and license terms.

| Reference | Source and license |
| --- | --- |
| Vercel Web Interface Guidelines | Vercel Labs · [Pinned version](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md) · [MIT license](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/LICENSE) |
| Emil Kowalski Skills | Emil Kowalski · [Pinned version](https://github.com/emilkowalski/skills/tree/f2a50de0df80919bea4a498af1c7d2b38bce5ebf) · [MIT license](https://github.com/emilkowalski/skills/blob/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/LICENSE) |
| Impeccable | Paul Bakaus · [Project](https://github.com/pbakaus/impeccable) · [Apache-2.0 license](https://github.com/pbakaus/impeccable/blob/main/LICENSE) |
| ClaudeKit Design System | [Public reference](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/main/.claude/skills/design-system/SKILL.md) |
| Vercel React Best Practices | [Plugin guide](https://github.com/openai/plugins/blob/main/plugins/vercel/skills/react-best-practices/SKILL.md) |
| Vercel Verification | [Plugin guide](https://github.com/openai/plugins/blob/main/plugins/vercel/skills/verification/SKILL.md) |
| OpenAI Visualize | [Visualization guide](https://learn.chatgpt.com/docs/visualizations) |

## Design library screenshots

AppFoundry uses [screenshots](docs/design-guidelines/case-images/) to compare design observations and help reviewers curate examples. In the [reference catalog](docs/design-guidelines/reference-library.json), each brand’s `cases[].capture` entry records the source page, capture or archive date, video frame position where applicable, and credits.

- The first viewport of Zocdoc’s landing page comes from the [Worth a Frame archive](https://worthaframe.com/framed/zocdoc).
- The Salesforce landing page comes from its [partnership page on Alibaba Cloud](https://www.aliyun.com/product/salesforce).
- The Gumroad example comes from [Rames Quinerie’s product page](https://ramesquinerie.gumroad.com/l/Solopreneur-Starter-OS).

The interfaces, trademarks, fonts, images, and creative works shown in the screenshots belong to their respective rights holders. AppFoundry’s code license does not cover this third-party material. Check the applicable permissions before publishing or reusing it.

## Runtime dependencies

The npm lockfile records the installed package versions and their licenses. npm fetches dependencies from upstream sources during installation. The repository excludes `node_modules`.

- MCP TypeScript SDK · [MIT license](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/LICENSE)
- Zod · [MIT license](https://github.com/colinhacks/zod/blob/main/LICENSE)
- Playwright · [Apache-2.0 license](https://github.com/microsoft/playwright/blob/main/LICENSE)
- sharp · [Apache-2.0 license](https://github.com/lovell/sharp/blob/main/LICENSE)
