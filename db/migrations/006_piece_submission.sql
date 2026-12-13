ALTER TABLE pieces ADD COLUMN submission_id uuid;
ALTER TABLE pieces ADD UNIQUE (owner_id, submission_id);
