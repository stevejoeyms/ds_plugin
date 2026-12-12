// DSH rc.5 loads this browser export as a classic script.
window.__ModuleLoader__.load({
  id: 'meeting-handoff',
  factory() {
    // The Workspace sidebar uses the same mainView reference source to locate
    // the current Session even while a different main panel is displayed.
    function currentWorkspaceId(sessions, workspaces) {
      const main = Object.values(sessions.list.getSnapshot().byId)
        .find((session) => session.retainedBy.mainView > 0);
      if (!main) return undefined;
      return workspaces.list.getSnapshot().items
        .find((workspace) => workspace.sessionIds.includes(main.id))?.workspaceId;
    }

    /**
     * Open a fresh DSH Session with an editable, unsent meeting draft.
     * On rejection the caller should keep the prompt available for manual copy.
     */
    async function continueMeeting(ctx, prompt) {
      if (typeof prompt !== 'string' || !prompt.trim()) {
        throw new Error('没有可继续处理的会议内容。');
      }

      const { layout, sessions, workspaces, uiWorkspace, conversation } = ctx ?? {};
      const input = conversation?.input;
      if (typeof layout?.beginNavigation !== 'function'
        || typeof sessions?.list?.getSnapshot !== 'function'
        || typeof sessions?.create !== 'function'
        || typeof sessions?.retain !== 'function'
        || typeof workspaces?.list?.getSnapshot !== 'function'
        || typeof uiWorkspace?.openSession !== 'function'
        || typeof input?.requestDraftInitialization !== 'function') {
        throw new Error('当前 DSH 不支持直接打开会议草稿，请手动复制到新会话。');
      }

      const workspaceId = currentWorkspaceId(sessions, workspaces);
      const navigation = layout.beginNavigation();
      // Omit sessionId so the controller does not reuse a blank holding a draft.
      // Without a current Workspace, let the Host choose its default directory.
      const sessionId = await sessions.create(workspaceId === undefined ? {} : { workspaceId });
      if (navigation.aborted) {
        throw new Error('已切换页面，会议内容未写入草稿。');
      }

      // The draft hook takes a live binding, not a raw id or a mounted editor.
      const reference = sessions.retain(sessionId, { source: 'meetingHandoff' });
      try {
        if (navigation.aborted) {
          throw new Error('已切换页面，会议内容未写入草稿。');
        }
        if (input.requestDraftInitialization(reference.binding, { prompt, whenDraftExists: 'keep' }) !== 'applied') {
          throw new Error('未能写入会话草稿，请手动复制会议内容。');
        }
        // openSession takes over ownership before the temporary reference is released.
        uiWorkspace.openSession(sessionId);
        return { sessionId };
      } finally {
        reference.release();
      }
    }

    return { continueMeeting };
  },
});
