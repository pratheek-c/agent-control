import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_PROMPT,
} from '../shared/limits';
import type {
  CustomAgentInput,
  PromptAttachmentInput,
  QueuedPromptInput,
  SettingsPatch,
} from '../shared/types';
import type { AgentControlApp } from './app';

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} is required`);
  }
  return value;
}

export function registerIpc(app: AgentControlApp): void {
  ipcMain.handle('app:snapshot', () => app.snapshot());

  ipcMain.handle('agents:rescan', async () => {
    await app.scan();
    return app.snapshot();
  });

  ipcMain.handle('agents:test', async (_event, agentId: unknown) => {
    return app.testAgent(requireString(agentId, 'agentId'));
  });

  ipcMain.handle('agents:add', async (_event, input: CustomAgentInput) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid agent');
    await app.addCustomAgent({
      id: typeof input.id === 'string' ? input.id : undefined,
      name: requireString(input.name, 'name'),
      vendor: input.vendor,
      description: input.description,
      command: requireString(input.command, 'command'),
      args: Array.isArray(input.args) ? input.args.map(String) : [],
      glyph: input.glyph,
      color: input.color,
    });
    return app.snapshot();
  });

  ipcMain.handle('agents:remove', async (_event, agentId: unknown) => {
    await app.removeCustomAgent(requireString(agentId, 'agentId'));
    return app.snapshot();
  });

  ipcMain.handle('agents:install', (_event, agentId: unknown) => {
    return app.installAgent(requireString(agentId, 'agentId'));
  });

  ipcMain.handle('agents:install-cancel', (_event, agentId: unknown) => {
    app.cancelInstall(requireString(agentId, 'agentId'));
  });

  ipcMain.handle('project:pick-folder', async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const result = window
      ? await dialog.showOpenDialog(window, {
          title: 'Choose a project folder',
          properties: ['openDirectory', 'createDirectory'],
          buttonLabel: 'Use this folder',
        })
      : await dialog.showOpenDialog({
          title: 'Choose a project folder',
          properties: ['openDirectory', 'createDirectory'],
          buttonLabel: 'Use this folder',
        });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('project:reveal', async (_event, path: unknown) => {
    const target = requireString(path, 'path');
    await shell.openPath(target);
  });

  ipcMain.handle(
    'project:create',
    (_event, input: { agentId?: string; path?: string; name?: string }) => {
      if (!input) throw new Error('Invalid project');
      const agentId = requireString(input.agentId, 'agentId');
      const path = requireString(input.path, 'path');
      const agent = app.findAgent(agentId);
      if (!agent) throw new Error('Agent not found');
      return app.store.createProject(agentId, path, input.name);
    },
  );

  ipcMain.handle(
    'project:rename',
    (_event, input: { projectId?: string; name?: string }) => {
      const projectId = requireString(input?.projectId, 'projectId');
      app.store.renameProject(projectId, requireString(input?.name, 'name'));
      return app.snapshot();
    },
  );

  ipcMain.handle('project:delete', (_event, projectId: unknown) => {
    const id = requireString(projectId, 'projectId');
    for (const chat of app.store.chatsForProject(id)) {
      app.manager.closeChat(chat.id);
    }
    app.store.deleteProject(id);
    return app.snapshot();
  });

  ipcMain.handle(
    'chat:create',
    (_event, input: { projectId?: string; title?: string }) => {
      const projectId = requireString(input?.projectId, 'projectId');
      return app.store.createChat(projectId, input?.title);
    },
  );

  ipcMain.handle('chat:get', (_event, chatId: unknown) => {
    return app.store.findChat(requireString(chatId, 'chatId')) ?? null;
  });

  ipcMain.handle(
    'chat:rename',
    (_event, input: { chatId?: string; title?: string }) => {
      app.store.renameChat(
        requireString(input?.chatId, 'chatId'),
        requireString(input?.title, 'title'),
      );
      return app.snapshot();
    },
  );

  ipcMain.handle('chat:delete', (_event, chatId: unknown) => {
    const id = requireString(chatId, 'chatId');
    app.manager.closeChat(id);
    app.store.deleteChat(id);
    return app.snapshot();
  });

  ipcMain.handle('chat:open', async (_event, chatId: unknown) => {
    const id = requireString(chatId, 'chatId');
    const outcome = await app.manager.openChat(id);
    const project = app.store.findProject(outcome.chat.projectId);
    const agent = app.findAgent(outcome.chat.agentId);
    if (!project) throw new Error('Project not found');
    if (!agent) throw new Error('Agent not found');
    return { chat: outcome.chat, project, agent };
  });

  ipcMain.handle(
    'sessions:list',
    (
      _event,
      input: {
        agentId?: string;
        chatId?: string;
        cwd?: string;
        cursor?: string;
      },
    ) => {
      let agentId = input?.agentId;
      let cwd = typeof input?.cwd === 'string' ? input.cwd : undefined;
      if (input?.chatId) {
        const chat = app.store.findChat(input.chatId);
        if (!chat) throw new Error('Chat not found');
        const project = app.store.findProject(chat.projectId);
        agentId = chat.agentId;
        cwd = project?.path ?? cwd;
      }
      return app.listAgentSessions(
        requireString(agentId, 'agentId'),
        cwd,
        typeof input?.cursor === 'string' ? input.cursor : undefined,
      );
    },
  );

  ipcMain.handle(
    'sessions:resume',
    (
      _event,
      input: { chatId?: string; sessionId?: string; title?: string },
    ) => {
      return app.resumeAgentSession(
        requireString(input?.chatId, 'chatId'),
        requireString(input?.sessionId, 'sessionId'),
        typeof input?.title === 'string' ? input.title : undefined,
      );
    },
  );

  ipcMain.handle('chat:close', async (_event, chatId: unknown) => {
    app.manager.closeChat(requireString(chatId, 'chatId'));
  });

  ipcMain.handle(
    'chat:prompt',
    async (
      _event,
      input: {
        chatId?: string;
        text?: string;
        attachments?: PromptAttachmentInput[];
        resources?: string[];
      },
    ) => {
      const rawAttachments = Array.isArray(input?.attachments)
        ? input.attachments
        : [];
      if (rawAttachments.length > MAX_ATTACHMENTS_PER_PROMPT) {
        throw new Error(
          `Attach at most ${MAX_ATTACHMENTS_PER_PROMPT} files to one message.`,
        );
      }
      const attachments: PromptAttachmentInput[] = rawAttachments.map(
        (attachment) => {
          if (!attachment || typeof attachment !== 'object')
            throw new Error('Invalid attachment');
          if (typeof attachment.data !== 'string' || !attachment.data)
            throw new Error('Invalid attachment data');
          const data = attachment.data.replace(/^data:[^,]*,/, '');
          if (Math.ceil((data.length * 3) / 4) > MAX_ATTACHMENT_BYTES) {
            throw new Error(
              `“${String(attachment.name ?? 'file')}” exceeds the ${MAX_ATTACHMENT_BYTES / 1048576} MB per-file limit.`,
            );
          }
          return {
            name: String(attachment.name ?? 'attachment'),
            mimeType: String(attachment.mimeType ?? 'application/octet-stream'),
            data,
            previewDataUrl:
              typeof attachment.previewDataUrl === 'string' &&
              attachment.previewDataUrl.startsWith('data:image/') &&
              attachment.previewDataUrl.length <= 300_000
                ? attachment.previewDataUrl
                : undefined,
          };
        },
      );
      const resources = Array.isArray(input?.resources)
        ? input.resources
            .filter(
              (r): r is string =>
                typeof r === 'string' && r.length > 0 && r.length <= 500,
            )
            .slice(0, 20)
        : [];
      await app.manager.sendPrompt(
        requireString(input?.chatId, 'chatId'),
        typeof input?.text === 'string' ? input.text : '',
        attachments,
        resources,
      );
    },
  );

  ipcMain.handle('chat:cancel', async (_event, chatId: unknown) => {
    await app.manager.cancel(requireString(chatId, 'chatId'));
  });

  ipcMain.handle(
    'chat:permission',
    async (
      _event,
      input: { chatId?: string; requestId?: string; optionId?: string | null },
    ) => {
      await app.manager.respondPermission(
        requireString(input?.chatId, 'chatId'),
        requireString(input?.requestId, 'requestId'),
        typeof input?.optionId === 'string' ? input.optionId : null,
      );
    },
  );

  ipcMain.handle(
    'chat:queue',
    async (
      _event,
      input: { chatId?: string; prompts?: QueuedPromptInput[] },
    ) => {
      app.store.setQueuedPrompts(
        requireString(input?.chatId, 'chatId'),
        Array.isArray(input?.prompts) ? input.prompts : [],
      );
    },
  );

  ipcMain.handle(
    'chat:config',
    async (
      _event,
      input: { chatId?: string; configId?: string; value?: string | boolean },
    ) => {
      const value = input?.value;
      if (typeof value !== 'string' && typeof value !== 'boolean') {
        throw new Error('value is required');
      }
      await app.manager.setConfigOption(
        requireString(input?.chatId, 'chatId'),
        requireString(input?.configId, 'configId'),
        value,
      );
    },
  );

  ipcMain.handle(
    'settings:auto-approve',
    (_event, input: { agentId?: string; enabled?: boolean }) => {
      app.store.setAutoApprove(
        requireString(input?.agentId, 'agentId'),
        Boolean(input?.enabled),
      );
      return app.snapshot();
    },
  );

  ipcMain.handle('settings:update', (_event, patch: SettingsPatch) => {
    if (!patch || typeof patch !== 'object')
      throw new Error('Invalid settings');
    return app.updateSettings(patch);
  });

  ipcMain.handle('chats:search', (_e, q: unknown) =>
    app.searchChats(typeof q === 'string' ? q : ''),
  );
  ipcMain.handle(
    'project:files',
    (_e, input: { projectId?: string; path?: string; query?: string }) =>
      app.listProjectFiles({
        projectId:
          typeof input?.projectId === 'string' ? input.projectId : undefined,
        path: typeof input?.path === 'string' ? input.path : undefined,
        query: typeof input?.query === 'string' ? input.query : undefined,
      }),
  );
  ipcMain.handle('project:git', (_e, path: unknown) =>
    app.gitInfo(requireString(path, 'path')),
  );
  ipcMain.handle('project:starters', (_e, path: unknown) =>
    app.starterPrompts(requireString(path, 'path')),
  );
  ipcMain.handle('stats:usage', () => app.usageStats());
  ipcMain.handle('app:diagnostics', () => app.diagnostics());
  ipcMain.handle('app:update-check', () => app.checkForUpdates());
  ipcMain.handle('agents:version', (_e, agentId: unknown) =>
    app.checkAgentVersion(requireString(agentId, 'agentId')),
  );
  ipcMain.handle('agents:update', (_e, agentId: unknown) =>
    app.updateAgent(requireString(agentId, 'agentId')),
  );
  ipcMain.handle('agents:uninstall', (_e, agentId: unknown) =>
    app.uninstallAgent(requireString(agentId, 'agentId')),
  );
  ipcMain.handle('chat:fork', (_e, chatId: unknown) =>
    app.forkChat(requireString(chatId, 'chatId')),
  );
  ipcMain.handle(
    'chat:truncate',
    (_e, input: { chatId?: string; itemId?: string }) =>
      app.truncateChatFrom(
        requireString(input?.chatId, 'chatId'),
        requireString(input?.itemId, 'itemId'),
      ),
  );
  ipcMain.handle(
    'chat:flags',
    (
      _e,
      input: {
        chatId?: string;
        flags?: { pinned?: boolean; archived?: boolean };
      },
    ) => {
      app.store.setChatFlags(requireString(input?.chatId, 'chatId'), {
        pinned:
          typeof input?.flags?.pinned === 'boolean'
            ? input.flags.pinned
            : undefined,
        archived:
          typeof input?.flags?.archived === 'boolean'
            ? input.flags.archived
            : undefined,
      });
      return app.snapshot();
    },
  );
  ipcMain.handle(
    'project:flags',
    (
      _e,
      input: {
        projectId?: string;
        flags?: { pinned?: boolean; archived?: boolean };
      },
    ) => {
      app.store.setProjectFlags(requireString(input?.projectId, 'projectId'), {
        pinned:
          typeof input?.flags?.pinned === 'boolean'
            ? input.flags.pinned
            : undefined,
        archived:
          typeof input?.flags?.archived === 'boolean'
            ? input.flags.archived
            : undefined,
      });
      return app.snapshot();
    },
  );
  ipcMain.handle('data:clear-transcripts', () => app.clearTranscripts());
  ipcMain.handle('data:storage', () => app.storageStats());
  ipcMain.handle('file:open', async (_e, path: unknown) => {
    await app.openFile(requireString(path, 'path'));
  });

  ipcMain.handle(
    'voice:transcribe',
    async (
      _event,
      input: { audio?: ArrayBuffer | Uint8Array; mimeType?: string },
    ) => {
      const audio = input?.audio;
      if (!(audio instanceof ArrayBuffer) && !(audio instanceof Uint8Array)) {
        throw new Error('Audio data is required');
      }
      const buffer =
        audio instanceof ArrayBuffer ? audio : audio.slice().buffer;
      return app.transcribe(
        buffer,
        typeof input?.mimeType === 'string' ? input.mimeType : 'audio/webm',
      );
    },
  );
}
