UPDATE bureaus
SET name = regexp_replace(btrim(name), '^Biro[[:space:]]+', '', 'i')
WHERE unit_type = 'biro'
  AND name ~* '^Biro[[:space:]]+';

UPDATE bureaus
SET name = regexp_replace(btrim(name), '^Bengkel[[:space:]]+', '', 'i')
WHERE unit_type = 'bengkel'
  AND name ~* '^Bengkel[[:space:]]+';
