import { useEffect, useState } from 'react';
import type { ShaderValue } from '../generated/protocol';
import { randomizeShaderParams } from '../lib/wallpaperRandomize';
import {
  parameterValue,
  wallpaperUniformValues,
  type ShaderParams,
  type WallpaperParameter,
  type WallpaperShader,
} from '../lib/wallpaperCatalog';
import { ColorSwatch } from '../ui/ColorSwatch';
import { Button } from '../ui/Button';
import { TextInput, TextArea } from '../ui/Field';
import { InfoTip } from '../ui/InfoTip';
import { NumberInput } from '../ui/NumberInput';
import { Selector } from '../ui/Selector';
import { Slider } from '../ui/Slider';
import { Switch } from '../ui/Switch';
import { Text } from '../ui/Text';

function ParameterText({
  param,
  value,
  onChange,
}: {
  param: WallpaperParameter;
  value: ShaderValue;
  onChange: (value: ShaderValue) => void;
}) {
  const serialized = param.kind === 'json' ? JSON.stringify(value, null, 2) : String(value);
  const [text, setText] = useState(serialized);
  const [error, setError] = useState(false);
  useEffect(() => {
    setText(serialized);
    setError(false);
  }, [serialized]);
  const change = (text: string) => {
    setText(text);
    try {
      const next = param.kind === 'json' ? JSON.parse(text) : text;
      if (param.kind === 'color' && !CSS.supports('color', text)) throw new Error('Invalid color');
      if (JSON.stringify(parameterValue(param, next)) !== JSON.stringify(next)) throw new Error('Invalid value');
      setError(false);
      onChange(next);
    } catch {
      setError(true);
    }
  };
  if (param.kind === 'color')
    return (
      <TextInput
        label={param.label}
        aria-label={`${param.label} value`}
        tip={param.description || undefined}
        value={text}
        onChange={change}
        mono
        error={error ? 'Enter a valid color.' : undefined}
        icon={<ColorSwatch label={`Pick ${param.label}`} value={text} onChange={change} />}
      />
    );
  const stops = param.name === 'stops' && Array.isArray(value) ? value : [];
  return (
    <div className="flex flex-col gap-2">
      <TextArea
        label={param.label}
        value={text}
        onChange={change}
        mono
        error={error ? 'Enter a valid parameter as JSON.' : undefined}
        tip={param.description || undefined}
      />
      {stops.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {stops.map((stop, index) =>
            stop && typeof stop === 'object' && !Array.isArray(stop) && typeof stop.color === 'string' ? (
              <ColorSwatch
                key={index}
                label={`Pick ${param.label} stop ${index + 1}`}
                value={stop.color}
                onChange={(color) =>
                  onChange(stops.map((stop, i) => (i === index ? { ...(stop as object), color } : stop)))
                }
              />
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

export function ShaderParameterFields({
  shader,
  params,
  onChange,
}: {
  shader: WallpaperShader;
  params: ShaderParams;
  onChange: (params: ShaderParams) => void;
}) {
  const values = wallpaperUniformValues(shader, params, 1);
  const set = (key: string, value: ShaderValue) => onChange({ ...params, [key]: value });
  return (
    <div className="flex flex-col gap-4">
      {shader.params.length === 0 && <Text color="secondary">{shader.label} has no parameters.</Text>}
      {shader.params.map((param) => {
        const value = values[param.name];
        const paramKey = `${shader.id}:${param.key}`;
        const common = { label: param.label, tip: param.description || undefined };
        if (param.kind === 'number') {
          if (param.min !== undefined && param.max !== undefined)
            return (
              <Slider
                key={paramKey}
                {...common}
                value={value as number}
                min={param.min}
                max={param.max}
                step={param.step ?? 0.01}
                onChange={(value: number) => set(param.key, value)}
              />
            );
          return (
            <NumberInput
              key={paramKey}
              {...common}
              value={value as number}
              onChange={(value) => {
                if (value !== null) set(param.key, value);
              }}
            />
          );
        }
        if (param.kind === 'boolean')
          return (
            <Switch key={paramKey} {...common} onChange={(value) => set(param.key, value)} checked={value as boolean} />
          );
        if (param.kind === 'select')
          return (
            <Selector
              key={paramKey}
              {...common}
              value={String(value)}
              options={param.options?.map((option) => ({ ...option, value: String(option.value) })) ?? []}
              onChange={(value) => {
                const option = param.options?.find((option) => String(option.value) === value);
                if (option) set(param.key, option.value);
              }}
            />
          );
        if (param.kind === 'position') {
          const position = value as { x: number; y: number };
          return (
            <div key={paramKey} className="flex flex-col gap-2">
              <div className="flex items-center gap-1">
                <Text>{param.label}</Text>
                {param.description && <InfoTip label={`About ${param.label}`}>{param.description}</InfoTip>}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <NumberInput
                  label={`${param.label} X`}
                  value={position.x}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(x) => {
                    if (x !== null) set(param.key, { ...position, x });
                  }}
                />
                <NumberInput
                  label={`${param.label} Y`}
                  value={position.y}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(y) => {
                    if (y !== null) set(param.key, { ...position, y });
                  }}
                />
              </div>
            </div>
          );
        }
        return <ParameterText key={paramKey} param={param} value={value} onChange={(value) => set(param.key, value)} />;
      })}
      {shader.params.length > 0 && (
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => onChange(randomizeShaderParams(shader, params))}>Randomize parameters</Button>
          <Button variant="ghost" onClick={() => onChange({})}>
            Reset parameters
          </Button>
        </div>
      )}
    </div>
  );
}
