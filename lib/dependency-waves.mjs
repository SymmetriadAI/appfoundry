// Keep declaration order within a wave. The caller decides which edges are
// optional before passing in the selected graph.
export function dependencyWaves(nodes) {
  const remaining = new Map();
  const dependents = new Map();
  for (const { id, requires } of nodes) {
    if (remaining.has(id)) throw new Error('Duplicate dependency node: ' + id);
    remaining.set(id, requires.length);
    for (const key of requires) {
      if (!dependents.has(key)) dependents.set(key, []);
      dependents.get(key).push(id);
    }
  }
  for (const id of dependents.keys()) {
    if (!remaining.has(id)) throw new Error('Unknown dependency: ' + id);
  }
  const waves = [];
  while (remaining.size) {
    const ready = [...remaining.keys()].filter(id => remaining.get(id) === 0);
    if (!ready.length) throw new Error('Dependency cycle involving ' + [...remaining.keys()].join(', '));
    waves.push(ready);
    for (const id of ready) {
      remaining.delete(id);
      for (const next of dependents.get(id) ?? []) remaining.set(next, remaining.get(next) - 1);
    }
  }
  return waves;
}
