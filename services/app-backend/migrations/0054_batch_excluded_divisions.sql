CREATE TABLE application_batch_excluded_divisions (
    batch_id BIGINT NOT NULL REFERENCES application_batches(id) ON DELETE CASCADE,
    employee_division_id BIGINT NOT NULL REFERENCES employee_divisions(id) ON DELETE RESTRICT,
    PRIMARY KEY (batch_id, employee_division_id)
);

CREATE INDEX application_batch_excluded_divisions_employee_idx
    ON application_batch_excluded_divisions (employee_division_id);
