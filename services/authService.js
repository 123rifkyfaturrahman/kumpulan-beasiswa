
import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  randomUUID,
} from 'node:crypto';
import { promisify } from 'node:util';
import { supabase } from './supabase.js';

const scrypt = promisify(scryptCallback);
const passwordKeyLength = 64;

function publicUser(user) {
  return {
    id: user.id,
    name: user.username,
    username: user.username,
  };
}

function validationError(message) {
  const error = new Error(message);
  error.code = 'VALIDATION';
  return error;
}

export async function registerUser({ username, password }) {
  const normalizedUsername = String(username || '').trim();
  const normalizedPassword = String(password || '');

  if (
    normalizedUsername.length < 3 ||
    normalizedUsername.length > 80 ||
    /[\u0000-\u001f\u007f]/.test(normalizedUsername)
  ) {
    throw validationError('Username harus terdiri dari 3 sampai 80 karakter.');
  }

  if (
    normalizedPassword.length < 8 ||
    normalizedPassword.length > 128
  ) {
    throw validationError('Kata sandi harus terdiri dari 8 sampai 128 karakter.');
  }

  const { data: existingUsers, error: searchError } = await supabase
    .from('users')
    .select('username');

  if (searchError) throw searchError;

  const usernameExists = existingUsers.some(
    (user) =>
      String(user.username).trim().toLowerCase() ===
      normalizedUsername.toLowerCase()
  );

  if (usernameExists) {
    const error = new Error('Username sudah digunakan. Silakan pilih username lain.');
    error.code = 'USERNAME_EXISTS';
    throw error;
  }

  const salt = randomBytes(16).toString('hex');
  const passwordHash = (
    await scrypt(normalizedPassword, salt, passwordKeyLength)
  ).toString('hex');

  const newUser = {
    id: randomUUID(),
    username: normalizedUsername,
    password_salt: salt,
    password_hash: passwordHash,
  };

  const { data, error } = await supabase
    .from('users')
    .insert(newUser)
    .select('id, username')
    .single();

  if (error) {
    if (error.code === '23505') {
      const duplicateError = new Error(
        'Username sudah digunakan. Silakan pilih username lain.'
      );
      duplicateError.code = 'USERNAME_EXISTS';
      throw duplicateError;
    }

    throw error;
  }

  return publicUser(data);
}

export async function authenticateUser({ username, password }) {
  const usernameKey = String(username || '').trim().toLowerCase();
  const normalizedPassword = String(password || '');

  if (!usernameKey || !normalizedPassword) return null;

  const { data: users, error } = await supabase
    .from('users')
    .select('id, username, password_salt, password_hash');

  if (error) throw error;

  const user = users.find(
    (candidate) =>
      String(candidate.username).trim().toLowerCase() === usernameKey
  );

  if (
    !user ||
    typeof user.password_salt !== 'string' ||
    typeof user.password_hash !== 'string'
  ) {
    return null;
  }

  const submittedHash = await scrypt(
    normalizedPassword,
    user.password_salt,
    passwordKeyLength
  );

  const storedHash = Buffer.from(user.password_hash, 'hex');

  if (
    storedHash.length !== submittedHash.length ||
    !timingSafeEqual(storedHash, submittedHash)
  ) {
    return null;
  }

  return publicUser(user);
}
