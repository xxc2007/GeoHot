# 导出字体（assets/export-fonts）

本目录的三个 OTF 是 **Noto Serif SC（思源宋体）** 的子集，由 `scripts/export/build-fonts.mjs` 生成，
只供 GEOHOT 的 PDF 导出（`packages/backend/src/export/pdf.ts`）嵌入使用。DOCX 不嵌字，只用系统
常见的「宋体 / 微软雅黑」字体名。

| 文件 | 字重 | 覆盖 | 大小 |
|---|---|---|---|
| `noto-serif-sc-400.otf` | Regular | 完整 GBK 两字节区 + 标点/上下标/符号 + 导出模板用字 | 约 6.7 MB |
| `noto-serif-sc-600.otf` | SemiBold | GB2312 两字节区 + 标点/符号 + 导出模板用字 | 约 2.2 MB |
| `noto-serif-sc-700.otf` | Bold | GB2312 两字节区 + 标点/符号 + 导出模板用字 | 约 2.2 MB |

- 上游：Noto CJK / Noto Serif SC，`https://github.com/notofonts/noto-cjk`（`Serif/SubsetOTF/SC`）。
- 许可：**SIL Open Font License, Version 1.1**（OFL-1.1），许可全文见同目录 `LICENSE`。
  OFL 允许嵌入、子集化与再分发；子集化字体不得单独售卖，须保留版权与许可声明（本文件与 `LICENSE`）。
- 源文件（由脚本按 SHA-256 校验）：

| 源文件 | SHA-256 |
|---|---|
| `NotoSerifSC-Regular.otf` | `e8f396decc1f0963a016a989c3d8852e863d1350996f573860a80767c83a1cd3` |
| `NotoSerifSC-SemiBold.otf` | `517d9736136b3b4e9aea742a7e1acda1922aea91a4425bd8db79281934055bf5` |
| `NotoSerifSC-Bold.otf` | `24693d48bdb9152f0a06b02af625638a1097abd6de4010ebba027f6e82710527` |

- 子集参数：`subset-font`（HarfBuzz）的 `{ noLayoutClosure: true, noHinting: true }`。Bold/SemiBold 的
  CFF 布局闭包在约 9k 字符集上会失败，而中文排版不需要 GSUB/GPOS 闭包，PDF 阅读器自带 hinting。
- 运行时缺字：`packages/backend/src/export/pdf-kit.ts` 用 pdfkit 内嵌字体对象的 `hasGlyphForCodePoint`
  逐字判断，SemiBold/Bold/Sans 缺字时回退到 Regular（例如生僻字或上标）。改模板文案引入新字符后，若
  只在 SemiBold/Bold 里用到，重建字体即可（脚本会扫描 `packages/backend/src/export/*.ts` 内的非 ASCII 字符）。
- 重建：`node scripts/export/build-fonts.mjs`（可用 `EXPORT_FONT_SRC_DIR` 指向本地源 OTF 目录，否则从上游下载）。
