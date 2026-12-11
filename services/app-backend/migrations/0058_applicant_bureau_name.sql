-- Allow applicants to store a manually entered Biro / Bengkel name on their profile
-- when employee_bureaus master data does not contain it.

ALTER TABLE applicants
    ADD COLUMN IF NOT EXISTS bureau_name TEXT;

-- Backfill applicants.bureau_name from each applicant's latest application that included
-- a bureau suffix in origin_unit ("<Departemen> / <Biro>").
WITH latest_bureaus AS (
    SELECT DISTINCT ON (applications.applicant_id)
        applications.applicant_id,
        LEFT(TRIM(SUBSTRING(applications.origin_unit FROM POSITION(' / ' IN applications.origin_unit) + 3)), 80) AS extracted_bureau
    FROM applications
    WHERE POSITION(' / ' IN COALESCE(applications.origin_unit, '')) > 0
      AND TRIM(SUBSTRING(applications.origin_unit FROM POSITION(' / ' IN applications.origin_unit) + 3)) <> ''
    ORDER BY applications.applicant_id, applications.created_at DESC, applications.id DESC
)
UPDATE applicants
SET bureau_name = latest_bureaus.extracted_bureau
FROM latest_bureaus
WHERE applicants.id = latest_bureaus.applicant_id
  AND applicants.bureau_id IS NULL
  AND applicants.bureau_name IS NULL
  AND applicants.department_id IS NOT NULL;
