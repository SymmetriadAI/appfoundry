const status = document.querySelector('#copy-status');

if (navigator.clipboard?.writeText) {
  for (const button of document.querySelectorAll('[data-copy]')) {
    const source = document.getElementById(button.dataset.copy);
    let resetTimer;
    button.parentElement.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(source.textContent);
        status.textContent = button.dataset.copy === 'mcp-command' ? '已复制注册 MCP 命令' : '已复制启动工作台命令';
        button.textContent = '已复制';
      } catch {
        status.textContent = '无法访问剪贴板。请选中代码后复制。';
        button.textContent = '请手动复制';
      }
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => { button.textContent = '复制命令'; }, 2200);
    });
  }
}
