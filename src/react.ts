import { useCallback, useEffect, useMemo, useRef } from 'react';
import { confetti } from './confetti';
import * as presets from './presets';
import { ConfettiStage } from './stage';
import type { BurstOptions, ConfettiHandle, EmitOptions, StageOptions } from './types';

export interface UseConfetti<T extends Element> {
  /**
   * Attach to an element to confine the confetti to it. Leave it unattached
   * to use the shared full-page stage.
   */
  ref: (element: T | null) => void;
  /** Fire a burst. Defaults to bursting from the centre of the stage. */
  fire(options?: BurstOptions): ConfettiHandle;
  /** Start a stream. */
  emit(options?: EmitOptions): ConfettiHandle;
  /** Run a built-in preset by name. */
  preset(name: presets.PresetName, options?: BurstOptions & EmitOptions): ConfettiHandle;
  /** The stage in use (created on first call). */
  stage(): ConfettiStage;
}

/**
 * Confetti for a React component.
 *
 * ```tsx
 * const { ref, fire } = useConfetti<HTMLDivElement>();
 * return <div ref={ref}><button onClick={(e) => fire({ origin: e.currentTarget })}>Ship</button></div>;
 * ```
 *
 * The stage is created on first use and destroyed when the component
 * unmounts. `options` are read when the stage is created.
 */
export function useConfetti<T extends Element = HTMLElement>(options?: StageOptions): UseConfetti<T> {
  const element = useRef<T | null>(null);
  const own = useRef<ConfettiStage | null>(null);
  const latest = useRef(options);
  latest.current = options;

  const drop = useCallback(() => {
    own.current?.destroy();
    own.current = null;
  }, []);

  const stage = useCallback((): ConfettiStage => {
    // Without an element or options of its own, share the page-wide stage.
    if (!element.current && !latest.current) return confetti.stage();
    return (own.current ??= new ConfettiStage({ ...latest.current, target: element.current ?? latest.current?.target }));
  }, []);

  const ref = useCallback(
    (next: T | null) => {
      if (next !== element.current) drop(); // the stage belonged to the old element
      element.current = next;
    },
    [drop],
  );

  useEffect(() => drop, [drop]);

  return useMemo(
    () => ({
      ref,
      stage,
      fire: (o?: BurstOptions) => stage().burst(o),
      emit: (o?: EmitOptions) => stage().emit(o),
      preset: (name: presets.PresetName, o?: BurstOptions & EmitOptions) => presets.run(stage(), name, o),
    }),
    [ref, stage],
  );
}
