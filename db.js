// Шар даних: схема SQLite, обмеження цілісності та початковий каталог ігор.
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL UNIQUE,
  min_players INTEGER NOT NULL CHECK (min_players >= 1),
  max_players INTEGER NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min > 0),
  description TEXT NOT NULL DEFAULT '',
  CHECK (max_players >= min_players)
);
CREATE TABLE IF NOT EXISTS meetings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id INTEGER NOT NULL REFERENCES games(id),
  organizer_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  place TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity >= 1),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','cancelled')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (meeting_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_meetings_starts_at ON meetings(starts_at);
CREATE INDEX IF NOT EXISTS idx_registrations_user ON registrations(user_id);
`;

const GAMES = [
  ['Катан', 3, 4, 75, 'Торгівля ресурсами та розбудова островів.'],
  ['Каркасон', 2, 5, 45, 'Викладання плиток і побудова середньовічного краєвиду.'],
  ['Dixit', 3, 8, 30, 'Асоціативна гра з ілюстрованими картками.'],
  ['Ticket to Ride', 2, 5, 60, 'Прокладання залізничних маршрутів Європою.'],
  ['Pandemic', 2, 4, 45, 'Кооперативна гра: команда рятує світ від епідемій.'],
  ['Монополія', 2, 6, 120, 'Класична економічна гра з купівлею власності.'],
  ['Мафія', 6, 12, 60, 'Командна гра на дедукцію та блеф.'],
  ['Шахи', 2, 2, 60, 'Класична стратегічна гра для двох гравців.'],
];

export function openDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM games').get();
  if (n === 0) {
    const ins = db.prepare(
      'INSERT INTO games (title, min_players, max_players, duration_min, description) VALUES (?,?,?,?,?)'
    );
    for (const g of GAMES) ins.run(...g);
  }
  return db;
}
