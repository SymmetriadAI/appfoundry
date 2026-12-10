# Landing page reference library

Browse the [case index with direct screenshot links](CASES.md) on GitHub, or open **工作台 → 设计库 → Landing Page 参考库** to search by product, audience, style or design question. Each entry links to its original site, dated capture and source. Use the CLI from the AppFoundry checkout for the same catalog.

```sh
npm run references -- developer workflow
npm run references -- 消费电子
```

## Sources and coverage

| Collection | Indexed material | What the evidence can show |
| --- | --- | --- |
| [Awesome Web Design References](https://github.com/jays0606/awesome-web-design-references) | 17 captured sites | Desktop load sequence, full desktop and mobile layouts, scroll frames and a link to the recording |
| [DesignTaste](https://github.com/ethanplusai/designtaste) | 8 additional sites | Dated desktop captures, including stitched or cropped views |
| [Sqrap](https://www.sqrap.com/designs.md) | 3 additional sites | Public desktop thumbnails and case details |
| [design-inspo](https://github.com/pengsonal/design-inspo) | 4 discovery links | Directories for finding whole pages, sections, heroes and motion references |

The [catalog](catalog.json) stores search metadata, original design questions, source URLs and capture checksums. Screenshots and recordings belong to their respective creators. The worker caches selected still images privately for comparison. Generated sites use their own content and assets. [Awesome reference notices](https://github.com/jays0606/awesome-web-design-references/blob/main/THIRD-PARTY-NOTICES.md) · [DesignTaste content policy](https://github.com/ethanplusai/designtaste/blob/main/CONTENT_POLICY.md) · [Sqrap](https://github.com/jaequery/sqrap)

## Worker use

The worker reads the confirmed product and chooses two or three relevant cases with different jobs. It attaches their actual rendered captures to a dedicated research session. At least one selected case supplies full desktop and mobile evidence. A design session then uses the resulting comparison matrix to produce original directions, copy and specifications. See the [production skill](../../../skills/landing-page-pipeline/SKILL.md) and [stage protocol](../../../protocol/README.md#landing-page-参考研究与成品审查).

With `APPFOUNDRY_CODEX_NETWORK=1` the worker loads missing images on demand. For an offline research worker, run the following once on a connected machine using the same `APPFOUNDRY_HOME` or transfer the resulting `reference-cache/` directory. Provide all entries for unrestricted automatic selection. To warm named entries only, append their catalog IDs.

```sh
npm run references -- --cache
```

To add a case, use a distinct product site, a source record, a capture date, bilingual search terms and a specific design question. Record only views the source actually provides. Pin repository captures to a commit and record SHA-256 for each image. Keep discovery directories separate from selectable cases. Recheck the new entry with the cache command and run the landing-pipeline tests. Refresh the Markdown index with `node bin/landing-references.mjs --markdown > docs/design-guidelines/landing-references/CASES.md`.
