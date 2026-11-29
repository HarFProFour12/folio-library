ALTER TABLE batch_book_saves
  ALTER COLUMN book_id DROP NOT NULL,
  ALTER COLUMN internal_code DROP NOT NULL,
  DROP CONSTRAINT batch_book_saves_book_id_fkey,
  DROP CONSTRAINT batch_book_saves_internal_code_fkey,
  ADD FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE SET NULL,
  ADD FOREIGN KEY (internal_code) REFERENCES copies(internal_code) ON DELETE SET NULL;

CREATE INDEX batch_book_saves_book ON batch_book_saves(book_id) WHERE book_id IS NOT NULL;
CREATE INDEX batch_book_saves_code ON batch_book_saves(internal_code) WHERE internal_code IS NOT NULL;
CREATE INDEX loans_copy ON loans(copy_id);
