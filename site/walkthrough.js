const trail = document.querySelector('[data-build-trail]');
if (trail) {
  const tablist = trail.querySelector('[data-trail-tabs]');
  const tabs = [...tablist.querySelectorAll('button')];
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));

  function select(index, focus = false) {
    tabs.forEach((tab, i) => {
      const selected = index === i;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[i].hidden = !selected;
    });
    if (focus) tabs[index].focus();
  }

  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', trail.dataset.label);
  for (const [index, tab] of tabs.entries()) {
    tab.setAttribute('role', 'tab');
    const panel = panels[index];
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    tab.addEventListener('click', () => select(index));
    tab.addEventListener('keydown', event => {
      const last = tabs.length - 1;
      const next = {
        ArrowLeft: index === 0 ? last : index - 1,
        ArrowRight: index === last ? 0 : index + 1,
        Home: 0,
        End: last,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(next, true);
    });
  }
  const activateFromFragment = () => {
    const index = panels.findIndex(panel => '#' + panel.id === window.location.hash);
    if (index !== -1) select(index);
  };
  for (const link of trail.querySelectorAll('.trail-next')) {
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const index = panels.findIndex(panel => '#' + panel.id === link.hash);
      if (index === -1) return;
      event.preventDefault();
      select(index, true);
    });
  }
  select(0);
  tablist.hidden = false;
  activateFromFragment();
  window.addEventListener('hashchange', activateFromFragment);
}
