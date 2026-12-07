import { randomBytes, scrypt as scryptCallback, timingSafeEqual, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const projectDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const authDataDirectory =
  process.env.AUTH_DATA_DIR ||
  (process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'CariBeasiswaID')
    : path.join(homedir(), '.caribeasiswa-id'));
const usersFile = path.join(authDataDirectory, 'users.json');
const legacyUsersFile = path.join(projectDirectory, 'data', 'users.json');
const passwordKeyLength = 64;
let storeQueue = Promise.resolve();

async function readUsersFrom(filePath) {
  const contents = await readFile(filePath, 'utf8');
  const users = JSON.parse(contents);
  if (!Array.isArray(users)) {
    throw new Error('Data akun tidak valid.');
  }
  return users;
}

async function readUsers() {
  try {
    return await readUsersFrom(usersFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try {
      return await readUsersFrom(legacyUsersFile);
    } catch (legacyError) {
      if (legacyError.code === 'ENOENT') return [];
      throw legacyError;
    }
  }
}

async function saveUsers(users) {
  await mkdir(authDataDirectory, { recursive: true });
  const temporaryFile = `${usersFile}.${randomBytes(8).toString('hex')}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(users, null, 2), { flag: 'wx' });
  await rename(temporaryFile, usersFile);
}

function withStoreLock(operation) {
  const result = storeQueue.then(operation);
  storeQueue = result.then(() => undefined, () => undefined);
  return result;
}

function publicUser(user) {
  const username = user.username || user.name;
  return { id: user.id, name: username, username };
}

export async function registerUser({ username, password }) {
  const normalizedUsername = String(username || '').trim();
  const normalizedPassword = String(password || '');

  if (
    normalizedUsername.length < 3 ||
    normalizedUsername.length > 80 ||
    /[\u0000-\u001f\u007f]/.test(normalizedUsername)
  ) {
    const error = new Error('Username harus terdiri dari 3 sampai 80 karakter.');
    error.code = 'VALIDATION';
    throw error;
  }
  if (normalizedPassword.length < 8 || normalizedPassword.length > 128) {
    const error = new Error('Kata sandi harus terdiri dari 8 sampai 128 karakter.');
    error.code = 'VALIDATION';
    throw error;
  }

  return withStoreLock(async () => {
    const users = await readUsers();
    const usernameKey = normalizedUsername.toLowerCase();
    if (
      users.some((user) =>
        String(user.username || user.name || '').trim().toLowerCase() === usernameKey
      )
    ) {
      const error = new Error('Username sudah digunakan. Silakan pilih username lain.');
      error.code = 'USERNAME_EXISTS';
      throw error;
    }

    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await scrypt(normalizedPassword, salt, passwordKeyLength)).toString('hex');
    const user = {
      id: randomUUID(),
      username: normalizedUsername,
      salt,
      passwordHash,
    };
    users.push(user);
    await saveUsers(users);
    return publicUser(user);
  });
}

export async function authenticateUser({ username, password }) {
  const usernameKey = String(username || '').trim().toLowerCase();
  const normalizedPassword = String(password || '');

  return withStoreLock(async () => {
    const users = await readUsers();
    const user = users.find(
      (candidate) =>
        String(candidate.username || candidate.name || '').trim().toLowerCase() === usernameKey
    );
    if (!user || typeof user.salt !== 'string' || typeof user.passwordHash !== 'string') {
      return null;
    }

    const submittedHash = await scrypt(normalizedPassword, user.salt, passwordKeyLength);
    const storedHash = Buffer.from(user.passwordHash, 'hex');
    if (storedHash.length !== submittedHash.length || !timingSafeEqual(storedHash, submittedHash)) {
      return null;
    }
    return publicUser(user);
  });
}
