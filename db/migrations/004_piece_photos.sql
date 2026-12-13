ALTER TABLE pieces ADD COLUMN extra_photo_urls text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(extra_photo_urls) <= 4 AND array_position(extra_photo_urls, NULL) IS NULL);
