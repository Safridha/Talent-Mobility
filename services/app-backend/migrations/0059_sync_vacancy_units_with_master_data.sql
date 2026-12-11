-- Link vacancy unit-kerja tables (divisions, departments) to Master Data
-- (employee_divisions, employee_departments) and synchronize names from Master Data.

ALTER TABLE divisions
    ADD COLUMN IF NOT EXISTS master_division_id BIGINT
    REFERENCES employee_divisions(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS divisions_master_division_id_key
    ON divisions (master_division_id)
    WHERE master_division_id IS NOT NULL;

ALTER TABLE departments
    ADD COLUMN IF NOT EXISTS master_department_id BIGINT
    REFERENCES employee_departments(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS departments_master_department_id_key
    ON departments (master_department_id)
    WHERE master_department_id IS NOT NULL;

COMMENT ON TABLE divisions IS 'Daftar divisi yang dibuka sebagai unit kerja tujuan lowongan.';
COMMENT ON COLUMN divisions.master_division_id IS 'Referensi ke Master Data divisi (employee_divisions.id).';
COMMENT ON TABLE departments IS 'Daftar departemen yang dibuka sebagai unit kerja tujuan lowongan.';
COMMENT ON COLUMN departments.master_department_id IS 'Referensi ke Master Data departemen (employee_departments.id).';
COMMENT ON TABLE bureaus IS 'Daftar biro/bengkel yang dibuka sebagai unit kerja tujuan lowongan.';

-- 1. Backfill divisions.master_division_id (exact normalized name, then parenthetical-stripped name).
UPDATE divisions AS d
SET master_division_id = matched.master_id
FROM (
    SELECT DISTINCT ON (d_inner.id)
        d_inner.id AS division_id,
        ed.id AS master_id
    FROM divisions d_inner
    JOIN employee_divisions ed
      ON lower(regexp_replace(btrim(d_inner.name), '\s+', ' ', 'g'))
           = lower(regexp_replace(btrim(ed.name), '\s+', ' ', 'g'))
      OR lower(regexp_replace(btrim(regexp_replace(d_inner.name, '\s*\([^)]*\)\s*', ' ', 'g')), '\s+', ' ', 'g'))
           = lower(regexp_replace(btrim(regexp_replace(ed.name, '\s*\([^)]*\)\s*', ' ', 'g')), '\s+', ' ', 'g'))
    WHERE d_inner.master_division_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM divisions existing WHERE existing.master_division_id = ed.id
      )
    ORDER BY d_inner.id,
        (lower(regexp_replace(btrim(d_inner.name), '\s+', ' ', 'g'))
           = lower(regexp_replace(btrim(ed.name), '\s+', ' ', 'g'))) DESC,
        ed.id ASC
) AS matched
WHERE d.id = matched.division_id
  AND d.master_division_id IS NULL;

-- Synchronize divisions.name with Master Data.
UPDATE divisions AS d
SET name = ed.name
FROM employee_divisions AS ed
WHERE d.master_division_id = ed.id
  AND d.name IS DISTINCT FROM ed.name
  AND NOT EXISTS (
      SELECT 1 FROM divisions other WHERE other.id <> d.id AND lower(other.name) = lower(ed.name)
  );

-- 2. Backfill departments.master_department_id within the matched division.
UPDATE departments AS dp
SET master_department_id = matched.master_id
FROM (
    SELECT DISTINCT ON (dp_inner.id)
        dp_inner.id AS department_id,
        edp.id AS master_id
    FROM departments dp_inner
    JOIN divisions d ON d.id = dp_inner.division_id
    JOIN employee_departments edp ON edp.division_id = d.master_division_id
    WHERE dp_inner.master_department_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM departments existing WHERE existing.master_department_id = edp.id
      )
      AND (
          -- Normalized name (& / dan / whitespace collapsed)
          regexp_replace(lower(btrim(dp_inner.name)), '(\s*&\s*|\s+dan\s+|\s+)', ' ', 'g')
            = regexp_replace(lower(btrim(edp.name)), '(\s*&\s*|\s+dan\s+|\s+)', ' ', 'g')
          -- Or parenthetical abbreviation + optional suffix (e.g. "... (HO&AO) 1" <-> "Departemen HO & AO 1")
          OR (
              dp_inner.name ~ '\([^)]+\)'
              AND regexp_replace(
                    btrim(lower(
                      'departemen '
                      || substring(dp_inner.name FROM '\(([^)]+)\)')
                      || COALESCE(' ' || substring(dp_inner.name FROM '\)\s*(.+)$'), '')
                    )),
                    '(\s*&\s*|\s+dan\s+|\s+)', ' ', 'g'
                  )
                = regexp_replace(lower(btrim(edp.name)), '(\s*&\s*|\s+dan\s+|\s+)', ' ', 'g')
          )
      )
    ORDER BY dp_inner.id,
        (lower(regexp_replace(btrim(dp_inner.name), '\s+', ' ', 'g'))
           = lower(regexp_replace(btrim(edp.name), '\s+', ' ', 'g'))) DESC,
        edp.id ASC
) AS matched
WHERE dp.id = matched.department_id
  AND dp.master_department_id IS NULL;

-- Synchronize departments.name with Master Data.
UPDATE departments AS dp
SET name = edp.name
FROM employee_departments AS edp
WHERE dp.master_department_id = edp.id
  AND dp.name IS DISTINCT FROM edp.name
  AND NOT EXISTS (
      SELECT 1
      FROM departments other
      WHERE other.division_id = dp.division_id
        AND other.id <> dp.id
        AND lower(other.name) = lower(edp.name)
  );

-- 3. Synchronize denormalized division/department names in job_postings.
UPDATE job_postings AS jp
SET division = d.name
FROM divisions AS d
WHERE jp.division_id = d.id
  AND jp.division IS DISTINCT FROM d.name;

UPDATE job_postings AS jp
SET department = dp.name
FROM departments AS dp
WHERE jp.department_id = dp.id
  AND jp.department IS DISTINCT FROM dp.name;
