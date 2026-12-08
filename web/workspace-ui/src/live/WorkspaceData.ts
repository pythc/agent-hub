import { createContext, useContext } from 'react';
import type { useWorkspace } from './useWorkspace';

export const WorkspaceData = createContext<ReturnType<typeof useWorkspace> | null>(null);
export const useWorkspaceData = () => useContext(WorkspaceData);
