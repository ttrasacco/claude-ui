export const state = { agents: [], plugins: { channels: [], mods: [] }, current: null, editing: null, editingTemplate: null };
export const currentAgent = () => state.agents.find((a) => a.id === state.current);
