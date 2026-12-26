import { blocksPresetDeletion, presetsInGroup, type PresetGroup } from '../shared/presets';
import type { Store } from './store';

export function deletePresetGroup(store:Store,group:PresetGroup,pendingIds:ReadonlySet<string>=new Set()):number {
  const presets=presetsInGroup(store.presets(),group);
  if(!presets.length)throw new Error('No hay robots en esta tabla para eliminar');
  if(presets.some(p=>pendingIds.has(p.id)))throw new Error('Cancela las activaciones en cola de esta tabla antes de eliminar sus robots');
  const activeIds=new Set(store.liveBots().filter(blocksPresetDeletion).map(bot=>bot.presetId));
  const blocked=presets.filter(preset=>preset.afterSale||preset.loopEnabled||activeIds.has(preset.id));
  if(blocked.length)throw new Error(`Detén los ${blocked.length} robots activos de esta tabla antes de eliminarlos`);
  store.deletePresets(presets.map(preset=>preset.id));
  return presets.length;
}
