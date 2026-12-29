import { createContext, useContext } from 'react';
import type { useWorkspace } from './useWorkspace';
import type { CheckpointTarget } from './contracts';

export const WorkspaceData = createContext<(ReturnType<typeof useWorkspace> & {
  openSettings: (tab: 'models' | 'connectors') => void;
  openCheckpoint: (target: CheckpointTarget) => void;
}) | null>(null);
export const useWorkspaceData = () => useContext(WorkspaceData);
