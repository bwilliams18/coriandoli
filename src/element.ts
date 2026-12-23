import { confetti } from './confetti';
import * as presets from './presets';
import { ConfettiStage } from './stage';
import type { BurstOptions, ConfettiHandle } from './types';

function parseOptions(json: string | null | undefined): BurstOptions {
  if (!json) return {};
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' ? (value as BurstOptions) : {};
  } catch {
    console.warn('[coriandoli] Could not parse confetti options as JSON:', json);
    return {};
  }
}

const list = (value: string | null): string[] | undefined =>
  value
    ?.split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/** The public surface of `<confetti-burst>`. */
export interface ConfettiBurstElement extends HTMLElement {
  /** Fire now. `origin` defaults to the trigger element, or the stage centre. */
  fire(options?: BurstOptions): ConfettiHandle;
}

/**
 * Register the `<confetti-burst>` element.
 *
 * ```html
 * <button id="buy">Buy</button>
 * <confetti-burst for="buy" preset="cannons" colors="gold, white"></confetti-burst>
 * ```
 *
 * Attributes:
 * - `for`: id of the element whose events fire the confetti (default: the parent element)
 * - `on`: event to listen for (default `click`); `visible` fires when scrolled into view, `load` fires at once
 * - `preset`: a preset name (`cannons`, `fireworks`, `streamers`, `pile`, …)
 * - `count`, `colors`, `shapes`, `material`: the common options, as attributes
 * - `options`: any other burst options, as JSON
 * - `contained`: confine the confetti to the parent element instead of the page
 */
export function defineConfettiElement(tag = 'confetti-burst'): void {
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;

  class ConfettiBurst extends HTMLElement implements ConfettiBurstElement {
    #stage: ConfettiStage | null = null;
    #disconnect: (() => void) | null = null;

    connectedCallback(): void {
      this.style.display = 'none';
      const trigger = this.#trigger();
      const on = this.getAttribute('on') ?? 'click';
      const abort = new AbortController();
      this.#disconnect = () => abort.abort();
      if (on === 'load') {
        queueMicrotask(() => this.isConnected && this.fire());
      } else if (on === 'visible') {
        if (!trigger || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver((entries) => {
          if (entries.some((entry) => entry.isIntersecting)) this.fire();
        });
        observer.observe(trigger);
        abort.signal.addEventListener('abort', () => observer.disconnect());
      } else {
        trigger?.addEventListener(on, () => this.fire(), { signal: abort.signal });
      }
    }

    disconnectedCallback(): void {
      this.#disconnect?.();
      this.#stage?.destroy();
      this.#stage = null;
    }

    #trigger(): Element | null {
      const id = this.getAttribute('for');
      return id ? this.ownerDocument.getElementById(id) : this.parentElement;
    }

    fire(options: BurstOptions = {}): ConfettiHandle {
      const merged: BurstOptions = { ...parseOptions(this.getAttribute('options')) };
      const count = Number(this.getAttribute('count'));
      if (count > 0) merged.count = count;
      const colors = list(this.getAttribute('colors'));
      if (colors) merged.colors = colors;
      const shapes = list(this.getAttribute('shapes'));
      if (shapes) merged.shapes = shapes;
      const material = this.getAttribute('material');
      if (material) merged.material = list(material) as BurstOptions['material'];
      const preset = this.getAttribute('preset');
      const trigger = this.#trigger();
      // Presets choose their own origins; a plain burst comes from the trigger.
      if (!preset && trigger && merged.origin === undefined) merged.origin = trigger;
      const contained = this.hasAttribute('contained') && this.parentElement;
      const stage = contained ? (this.#stage ??= new ConfettiStage({ target: contained })) : confetti.stage();
      return presets.run(stage, preset, { ...merged, ...options });
    }
  }

  customElements.define(tag, ConfettiBurst);
}

/**
 * Fire confetti from any element with a `data-confetti` attribute when it is
 * clicked. The attribute's value names a preset (empty means a plain burst
 * from the element), and `data-confetti-options` holds burst options as JSON.
 *
 * ```html
 * <button data-confetti>Like</button>
 * <button data-confetti="fireworks" data-confetti-options='{"shells": 3}'>Launch</button>
 * ```
 *
 * One delegated listener covers the whole document, including elements added
 * later. Returns a function that removes it.
 */
export function enableDataConfetti(root: Document | Element = document): () => void {
  const onClick = (event: Event) => {
    const source = event.target instanceof Element ? event.target.closest('[data-confetti]') : null;
    if (!source || !root.contains(source)) return;
    const preset = source.getAttribute('data-confetti');
    const options = parseOptions(source.getAttribute('data-confetti-options'));
    if (!preset && options.origin === undefined) options.origin = source;
    presets.run(confetti.stage(), preset, options);
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}
