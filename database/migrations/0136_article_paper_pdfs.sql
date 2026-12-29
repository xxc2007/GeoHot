-- 2026-12-28 前沿地理学术论文条目的原论文开放获取 PDF 入口：
-- 每条条目一行，缓存解析出的论文标识（DOI / arXiv ID / PMCID）与“已校验可直连”的 OA PDF 地址；
-- 没有合法 OA 直链的记为 none（含 not_paper / closed_access / no_direct_pdf 等原因），
-- 解析或上游临时失败的记为 error，用 check_after 退避避免反复请求外部服务。
CREATE TABLE IF NOT EXISTS article_paper_pdfs (
  article_id     text PRIMARY KEY REFERENCES articles (id) ON DELETE CASCADE,
  status         text NOT NULL CHECK (status IN ('available', 'none', 'error')),
  reason         text,
  doi            text,
  arxiv_id       text,
  pmcid          text,
  pdf_url        text,
  pdf_source     text,
  pdf_license    text,
  pdf_host_type  text,
  verified_by    text CHECK (verified_by IS NULL OR verified_by IN ('http_pdf')),
  -- 连续失败次数（available / none 后归零）；error 时按它退避
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error     text,
  check_after    timestamptz NOT NULL DEFAULT now(),
  checked_at     timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'available' OR (pdf_url IS NOT NULL AND pdf_source IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS article_paper_pdfs_due_idx ON article_paper_pdfs (check_after);

COMMENT ON TABLE article_paper_pdfs IS '前沿地理论文条目的原论文 OA PDF 缓存：仅 status=available 时页面显示下载入口；pdf_url 必须是校验过返回 application/pdf（或 octet-stream 且文件头 %PDF-）的直链。';
