CREATE TABLE batch_book_saves (
  librarian_id integer NOT NULL REFERENCES librarians(id),
  save_key uuid NOT NULL,
  book_id integer NOT NULL REFERENCES books(id),
  internal_code text NOT NULL REFERENCES copies(internal_code),
  PRIMARY KEY (librarian_id, save_key)
);
