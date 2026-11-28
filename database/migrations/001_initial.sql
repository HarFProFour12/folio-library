CREATE TABLE librarians (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_.-]{3,40}$'),
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'librarian' CHECK (role IN ('admin', 'librarian')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  librarian_id integer NOT NULL REFERENCES librarians(id),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE login_limits (
  key text PRIMARY KEY,
  attempts integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX login_limits_expiry ON login_limits(expires_at);
CREATE TABLE books (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  author text NOT NULL CHECK (length(btrim(author)) BETWEEN 1 AND 240),
  publisher text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  cover_image text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by integer NOT NULL REFERENCES librarians(id),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1
);
CREATE INDEX books_title_author ON books(lower(title), lower(author));
CREATE SEQUENCE copy_code_seq;
-- Pad the sequence to at least four digits, preserving all larger values.
CREATE FUNCTION next_copy_code() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT 'B' || lpad(value, greatest(4,length(value)), '0')
  FROM (SELECT nextval('copy_code_seq')::text AS value) seq
$$;
CREATE TABLE copies (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  book_id integer NOT NULL REFERENCES books(id),
  internal_code text UNIQUE NOT NULL DEFAULT next_copy_code(),
  shelf_location text NOT NULL CHECK (length(btrim(shelf_location)) BETWEEN 1 AND 80),
  condition text NOT NULL CHECK (condition IN ('Excellent','Good','Fair','Poor')),
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','borrowed'))
);
CREATE INDEX copies_book ON copies(book_id);
CREATE TABLE loans (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  copy_id integer NOT NULL REFERENCES copies(id),
  borrower_name text NOT NULL CHECK (length(btrim(borrower_name)) BETWEEN 1 AND 160),
  checkout_date timestamptz NOT NULL DEFAULT now(),
  due_date date NOT NULL,
  return_date timestamptz,
  checked_out_by integer NOT NULL REFERENCES librarians(id),
  returned_to integer REFERENCES librarians(id),
  CHECK ((return_date IS NULL) = (returned_to IS NULL)),
  CHECK (return_date IS NULL OR return_date >= checkout_date)
);
CREATE UNIQUE INDEX loans_one_open_per_copy ON loans(copy_id) WHERE return_date IS NULL;
CREATE INDEX loans_checkout_date ON loans(checkout_date DESC);

-- All loan writes update the locked copy in the same transaction.
CREATE FUNCTION sync_copy_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE copies SET status = 'borrowed' WHERE id = NEW.copy_id AND status = 'available';
    IF NOT FOUND THEN RAISE EXCEPTION 'Copy is already borrowed' USING ERRCODE = '23505'; END IF;
  ELSIF OLD.return_date IS NULL AND NEW.return_date IS NOT NULL THEN
    UPDATE copies SET status = 'available' WHERE id = OLD.copy_id;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER loans_sync_copy AFTER INSERT OR UPDATE OF return_date ON loans
FOR EACH ROW EXECUTE FUNCTION sync_copy_status();
CREATE TABLE login_grants (
  code_hash text PRIMARY KEY,
  challenge text NOT NULL,
  librarian_id integer NOT NULL REFERENCES librarians(id),
  expires_at timestamptz NOT NULL
);
