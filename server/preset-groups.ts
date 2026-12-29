import { blocksPresetDeletion, presetsInGroup, type PresetGroup } from '../shared/presets';
import { PresetConflictError, type Store } from './store';

export interface FrozenPresetVersions {
  id: string;
  revision: number;
}

function revisionOf(preset: { revision?: number }): number {
  return typeof preset.revision === 'number' && Number.isInteger(preset.revision) && preset.revision >= 0 ? preset.revision : 0;
}

export function assertFrozenPresetVersions(
  actual: Array<{ id: string; revision?: number }>,
  expected: FrozenPresetVersions[] | undefined,
  context = 'La lista cambió. Revisa de nuevo las configuraciones.',
): void {
  if (!expected?.length) {
    throw new PresetConflictError('Falta la lista revisada de configuraciones. Actualiza la tabla y vuelve a revisar antes de confirmar.');
  }
  const expectedMap = new Map<string, number>();
  for (const item of expected) {
    if (expectedMap.has(item.id)) throw new PresetConflictError('La lista revisada tiene configuraciones repetidas. Vuelve a revisar el grupo.');
    expectedMap.set(item.id, item.revision);
  }
  if (expectedMap.size !== actual.length) throw new PresetConflictError(context);
  for (const preset of actual) {
    if (!expectedMap.has(preset.id) || expectedMap.get(preset.id) !== revisionOf(preset)) {
      throw new PresetConflictError(context);
    }
  }
}

/**
 * Borra un grupo solo si el conjunto {id,revision} congelado por el usuario
 * sigue siendo exactamente el grupo vigente. La comprobación y el borrado
 * ocurren en la misma transacción: ante cualquier diferencia se lanza
 * PresetConflictError (409) y no se borra ninguna fila.
 */
export function deletePresetGroup(
  store: Store,
  group: PresetGroup,
  pendingIds: ReadonlySet<string> = new Set(),
  expected?: FrozenPresetVersions[],
): number {
  return store.transaction(() => {
    const presets = presetsInGroup(store.presets(), group);
    if (!presets.length) throw new Error('No hay robots en esta tabla para eliminar');
    assertFrozenPresetVersions(presets, expected, `La lista cambió. Revisa de nuevo las ${presets.length} configuraciones.`);
    if (presets.some(p => pendingIds.has(p.id))) throw new Error('Cancela las activaciones en cola de esta tabla antes de eliminar sus robots');
    const activeIds = new Set(store.liveBots().filter(blocksPresetDeletion).map(bot => bot.presetId));
    const blocked = presets.filter(preset => preset.afterSale || preset.loopEnabled || activeIds.has(preset.id));
    if (blocked.length) throw new Error(`Detén los ${blocked.length} robots activos de esta tabla antes de eliminarlos`);
    store.deletePresets(presets.map(preset => preset.id));
    return presets.length;
  });
}
