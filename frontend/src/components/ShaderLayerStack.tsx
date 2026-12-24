import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import type { ShaderLayer } from '../generated/protocol';
import {
  MAX_WALLPAPER_SHADER_LAYERS,
  SHADER_BLEND_MODES,
  WALLPAPER_SHADERS,
  createShaderLayer,
  findWallpaperShader,
  shaderAcceptsInput,
} from '../lib/wallpaperCatalog';
import { ShaderParameterFields } from './ShaderParameterFields';
import { IconButton } from '../ui/Button';
import { Card } from '../ui/Card';
import { Collapsible } from '../ui/Collapsible';
import { Selector } from '../ui/Selector';
import { Slider } from '../ui/Slider';
import { Switch } from '../ui/Switch';
import { Text } from '../ui/Text';

const SHADER_OPTIONS = [
  { title: 'Generators', kind: 'generator', category: null },
  { title: 'Stylize effects', kind: 'effect', category: 'Stylize' },
  { title: 'Adjustment effects', kind: 'effect', category: 'Adjustments' },
  { title: 'Distortion effects', kind: 'effect', category: 'Distortions' },
  { title: 'Blur effects', kind: 'effect', category: 'Blurs' },
  { title: 'Interactive effects', kind: 'effect', category: 'Interactive' },
].map(({ title, kind, category }) => ({
  title,
  options: WALLPAPER_SHADERS.filter(
    (shader) => shader.kind === kind && (!category || shader.category === category),
  ).map((shader) => ({ value: shader.id, label: shader.label })),
}));

function ShaderLayerCard({
  layer,
  index,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  layer: ShaderLayer;
  index: number;
  count: number;
  onChange: (layer: ShaderLayer) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const shader = findWallpaperShader(layer.shader);
  const name = `Layer ${index + 1}`;
  const set = (patch: Partial<ShaderLayer>) => onChange({ ...layer, ...patch });
  return (
    <Card className="p-3">
      <div role="group" aria-label={`${name}: ${shader?.label ?? layer.shader}`} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-48">
            <Selector
              label={name}
              value={layer.shader}
              options={SHADER_OPTIONS}
              onChange={(shader) => set({ shader, params: {} })}
              error={shader ? undefined : `Unknown shader "${layer.shader}".`}
              search="Search shaders"
            />
          </div>
          <div className="flex items-center gap-2">
            <Switch
              label={`${name} enabled`}
              onChange={(enabled) => set({ enabled })}
              hideLabel
              checked={layer.enabled}
            />
            <IconButton
              label={`Move ${name.toLowerCase()} up`}
              icon={<ArrowUp />}
              variant="ghost"
              onClick={() => onMove(-1)}
              disabled={index === 0}
            />
            <IconButton
              label={`Move ${name.toLowerCase()} down`}
              icon={<ArrowDown />}
              variant="ghost"
              onClick={() => onMove(1)}
              disabled={index === count - 1}
            />
            <IconButton label={`Remove ${name.toLowerCase()}`} icon={<Trash2 />} variant="ghost" onClick={onRemove} />
          </div>
        </div>
        {shader && (
          <Text variant="supporting">
            {shader.kind === 'effect' ? 'Effect: ' : 'Generator: '}
            {shader.description}
          </Text>
        )}
        {shader && (
          <Collapsible defaultOpen={count === 1} label={`${shader.label} settings`}>
            <div className="flex flex-col gap-4 pt-3">
              <Selector
                label="Blend mode"
                value={layer['blend-mode']}
                options={SHADER_BLEND_MODES}
                onChange={(mode) => set({ 'blend-mode': mode as ShaderLayer['blend-mode'] })}
              />
              <Slider
                label="Layer opacity"
                value={layer.opacity}
                min={0}
                max={1}
                step={0.01}
                formatValue={(value) => value.toFixed(2)}
                onChange={(opacity: number) => set({ opacity })}
              />
              {shaderAcceptsInput(shader) && (
                <Switch
                  label="Interactive"
                  onChange={(interactive) => set({ interactive })}
                  tip="Follow the mouse or terminal cursor, as enabled above."
                  checked={layer.interactive}
                />
              )}
              <ShaderParameterFields shader={shader} params={layer.params} onChange={(params) => set({ params })} />
            </div>
          </Collapsible>
        )}
      </div>
    </Card>
  );
}

/** Editor for the wallpaper shader stack, bottom layer first. */
export function ShaderLayerStack({
  layers,
  onChange,
}: {
  layers: ShaderLayer[];
  onChange: (layers: ShaderLayer[]) => void;
}) {
  // Card keys that follow their layers through moves and removals.
  const ids = useRef<number[]>([]);
  const nextId = useRef(0);
  while (ids.current.length < layers.length) ids.current.push(nextId.current++);
  ids.current.length = layers.length;
  const move = (index: number, delta: number) => {
    const next = [...layers];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    [ids.current[index], ids.current[index + delta]] = [ids.current[index + delta], ids.current[index]];
    onChange(next);
  };
  const remove = (index: number) => {
    ids.current.splice(index, 1);
    onChange(layers.filter((_, i) => i !== index));
  };
  const full = layers.length >= MAX_WALLPAPER_SHADER_LAYERS;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Text weight="medium">Shader layers</Text>
        <Text variant="supporting">
          Layers draw in list order, each on top of the ones before it. Generators draw new content; effects process
          every layer before them. Requires WebGPU.
        </Text>
      </div>
      {layers.map((layer, index) => (
        <ShaderLayerCard
          key={ids.current[index]}
          layer={layer}
          index={index}
          count={layers.length}
          onChange={(layer) => onChange(layers.map((current, i) => (i === index ? layer : current)))}
          onMove={(delta) => move(index, delta)}
          onRemove={() => remove(index)}
        />
      ))}
      <Selector
        label="Add shader layer"
        placeholder="Add a generator or effect"
        value={null}
        options={SHADER_OPTIONS}
        onChange={(shader) => onChange([...layers, createShaderLayer(shader)])}
        disabled={full}
        disabledReason={`At most ${MAX_WALLPAPER_SHADER_LAYERS} layers.`}
        search="Search shaders"
      />
    </div>
  );
}
