import recipes from '../../../docs/design-guidelines/style-library/motion-patterns.json';
import { t } from '../lib/locale';

const recipeLabels: Record<string, string> = {
  'route-transition': '应用路由转场',
  'cross-document': '多页转场',
  'disclosure-expand': '折叠与展开',
  'tab-indicator': '标签切换',
  'overlay-enter-exit': '弹层过渡',
  'tactile-press': '按压反馈',
  'live-status': '实时状态',
  'hero-choreography': '首屏错峰',
  'scroll-reveal': '滚动揭示',
  'chapter-handoff': '章节衔接',
  'anchor-navigation': '锚点导航',
  'interactive-showcase': '交互产品演示',
  'scroll-depth': '滚动视差景深',
  'surface-highlight': '表面光感高亮',
};

export function motionRecipeSearchText() {
  return recipes.patterns.map(recipe => [recipe.id, t(recipeLabels[recipe.id]), recipe.trigger, recipe.implementation,
    recipe.static, recipe.example, ...(recipe.properties ?? [])].join(' ')).join(' ');
}

export function MotionRecipes() {
  return <div className="motion-recipes">
    {recipes.patterns.map(recipe => <details className="font-resources" key={recipe.id}>
      <summary>{recipeLabels[recipe.id] ? t(recipeLabels[recipe.id]) : recipe.id}</summary>
      <div lang="en">
        <p>{recipe.implementation}</p>
        <p>{recipe.static}</p>
        {recipe.properties?.length > 0 && <p><strong>Properties:</strong> <code>{recipe.properties.join(', ')}</code></p>}
        {recipe.avoidWhen && <p><strong>Avoid when:</strong> {recipe.avoidWhen}</p>}
        <pre><code>{recipe.example}</code></pre>
      </div>
    </details>)}
  </div>;
}
