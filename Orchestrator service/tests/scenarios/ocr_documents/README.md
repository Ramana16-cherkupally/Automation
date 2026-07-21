# OCR eval documents

One **folder per case**, named after the case `id`. Drop the sample attachment(s)
(PNG/JPG screenshot, PDF, `.xlsx`, `.docx`) into its folder — the harness
auto-discovers them, so you don't name them in the YAML.

```
ocr_documents/
  blr-hyd-roundtrip/        <- folder == case id
    <your image>.png        <- just drop it here

  multi-screenshot-case/    <- several images from ONE email
    option1.png             <- all of them are extracted and
    option2.png                concatenated, mirroring the live pipeline
```

To add a case:

1. Create a folder here named after the case id, e.g. `blr-hyd-roundtrip/`.
2. Drop the document(s) into that folder (any names). A folder with several files
   is the multi-image case — all are extracted and combined; `expect` may span
   them. Use `file:` on the case to pin a subset.
3. Append a record to `../ocr_eval.yaml` with that `id` and the expected text
   (see the schema header there).
4. Run it:

   ```
   RUN_OCR_EVALS=1 python -m pytest -m ocr -v
   RUN_OCR_EVALS=1 python -m pytest -m ocr -k blr-hyd -v   # one case
   ```

A case whose folder is empty is **skipped** (not failed), so records can be added
before their documents arrive.

Image cases make live AWS Textract calls (needs AWS creds + the configured
`bedrock_region`). PDF/Office cases run offline. A plain `pytest` skips the whole
suite.

> PII: these are real customer-style documents (names, PNRs, contact details).
> The documents are **gitignored** (see `.gitignore` here) and stay local — only
> the folder structure (`.gitkeep`), this README, and the YAML cases are
> committed. A fresh clone / CI has no images, so those cases simply **skip**.
> Share the document corpus out-of-band, not via git.
