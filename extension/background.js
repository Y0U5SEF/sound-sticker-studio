// The toolbar button opens the studio in its own tab (encoding needs more room and time than a popup gets).
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('editor/editor.html')
  const [existing] = await chrome.tabs.query({ url })
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true })
    await chrome.windows.update(existing.windowId, { focused: true })
  } else {
    await chrome.tabs.create({ url })
  }
})
