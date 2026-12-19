import bcrypt from 'bcryptjs';
import { describe, expect, it } from 'vitest';
import type { User } from '../domain/models';
import { mustChangeLocalPassword } from '../services/auth/passwords';

function user(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    username: 'admin',
    passwordHash: bcrypt.hashSync('Str0ng-Passw0rd!', 4),
    role: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('rotation of the default admin password', () => {
  it('forces an existing installation still on admin123 to change it at login', () => {
    expect(mustChangeLocalPassword(user({ passwordHash: bcrypt.hashSync('admin123', 4) }))).toBe(true);
  });

  it('forces a freshly created admin (random password, flagged) to change it', () => {
    expect(mustChangeLocalPassword(user({ mustChangePassword: true }))).toBe(true);
  });

  it('does not nag a user who already changed the password', () => {
    expect(mustChangeLocalPassword(user())).toBe(false);
  });
});
