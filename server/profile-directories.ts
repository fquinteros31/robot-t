import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Internal registry that assigns one private directory tree per profile.
 * Request bodies never provide any path segment: callers must use a profile
 * identifier already registered here by the server.
 */
export class ProfileDirectoryRegistry {
  private readonly directories = new Map<string, string>();

  constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true });
  }

  register(profileId: string, directory: string): string {
    if (!profileId || /[\\/\0]/.test(profileId) || profileId === '.' || profileId === '..') {
      throw new Error('Identificador de perfil inválido');
    }
    const root = resolve(this.root);
    const target = resolve(directory);
    if (target !== root && !target.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) {
      throw new Error('El directorio del perfil debe permanecer dentro del registro interno.');
    }
    mkdirSync(target, { recursive: true });
    this.directories.set(profileId, target);
    return target;
  }

  /** Creates a fresh directory below the registry root for a new profile. */
  registerNew(profileId: string): string {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(profileId)) throw new Error('Identificador de perfil inválido');
    return this.register(profileId, join(this.root, 'profiles', profileId));
  }

  directoryFor(profileId: string): string {
    const directory = this.directories.get(profileId);
    if (!directory) throw new Error('Perfil no disponible');
    return directory;
  }

  backupDirectoryFor(profileId: string): string {
    const directory = join(this.directoryFor(profileId), 'backups');
    mkdirSync(directory, { recursive: true });
    return directory;
  }

  historyDirectoryFor(profileId: string): string {
    return join(this.directoryFor(profileId), 'backtest-history');
  }

  optimizationDirectoryFor(profileId: string): string {
    const directory = join(this.directoryFor(profileId), 'optimization-files');
    mkdirSync(directory, { recursive: true });
    return directory;
  }

  profiles(): string[] {
    return [...this.directories.keys()];
  }
}
