import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Box,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Slider,
  Switch,
  Typography,
} from '@mui/material';
import {
  Close as CloseIcon,
  RestartAlt,
  Settings as SettingsIcon,
} from '@mui/icons-material';
import {
  AMBITION_BAND_MAX,
  SEARCH_MAX_NODES_LIMIT,
  SEARCH_PRESET_BUDGETS,
  UI_TEXT_SCALES,
  getSettings,
  saveSettings,
  subscribeSettings,
  type CraftBuddySettings,
  type SearchPresetId,
  type UiTextScale,
} from '../settings';
import {
  getManualOverlayGeometry,
  resetOverlayGeometry,
  subscribeOverlayGeometry,
} from '../settings/overlayGeometry';
import { formatAmbitionBands } from './ambitionBands';
import {
  formatSearchGoalPriorityBias,
  SEARCH_GOAL_PRIORITY_BIAS_STEP,
} from '../utils/searchGoalPriority';
import {
  ActionButton,
  badgeSx,
  Disclosure,
  DisclosureGroup,
  Help,
  HELP_DISMISS_EVENT,
  PanelHeading,
  SectionCard,
} from './components';
import {
  colors,
  fonts,
  scrollbarSx,
  tokens,
  uiLayers,
  reducedMotionSx,
  focusRing,
} from './theme';
import { ChoiceGroup } from './components/ChoiceGroup';
import { PlayRulesSection } from './PlayRulesSection';
import type { PlayRuleCatalog } from '../settings/playRules';

interface SettingsPanelProps {
  onSettingsChange?: (settings: CraftBuddySettings) => void;
  /** Compatibility fallback: a commit invokes only one owner callback. */
  onSearchSettingsChange?: (settings: CraftBuddySettings) => void;
  version?: string;
  safetyControl?: React.ReactNode;
  /** Skills and buffs of the current craft; absent outside one. */
  playRuleCatalog?: PlayRuleCatalog;
}

const PRESETS: ReadonlyArray<{ id: SearchPresetId; label: string }> = [
  { id: 'instant', label: 'Instant' },
  { id: 'fast', label: 'Fast' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'high_accuracy', label: 'High accuracy' },
  { id: 'max', label: 'Max' },
];

const PERFECTION_BAND_GOAL_HELP =
  'Auto aims for the recipe’s target tier. Choose more bands to keep working toward extra stars.';
const COMPLETION_BAND_CEILING_HELP =
  'Auto follows the recipe. A lower ceiling redirects spare turns toward perfection, without lowering the tier requirement.';

type SearchSettingKey =
  | 'lookaheadDepth'
  | 'searchTimeBudgetMs'
  | 'searchMaxNodes'
  | 'searchBeamWidth'
  | 'searchGoalPriorityBias'
  | 'perfectionBandGoal'
  | 'completionBandCeiling'
  | 'overcraftAmbition'
  | 'searchThreads'
  | 'skillRules'
  | 'keptBuffs';
const SEARCH_SETTINGS: SearchSettingKey[] = [
  'lookaheadDepth',
  'searchTimeBudgetMs',
  'searchMaxNodes',
  'searchBeamWidth',
  'searchGoalPriorityBias',
  'perfectionBandGoal',
  'completionBandCeiling',
  'overcraftAmbition',
  'searchThreads',
  'skillRules',
  'keptBuffs',
];

const SliderSetting = memo(function SliderSetting({
  label,
  tooltip,
  draftValue,
  min,
  max,
  step = 1,
  format = String,
  onCommit,
  marks = false,
  directional = false,
  endLabels,
}: {
  label: string;
  tooltip: string;
  draftValue: number;
  min: number;
  max: number;
  step?: number;
  format?: (value: number) => string;
  onCommit: (value: number) => void;
  marks?: boolean;
  directional?: boolean;
  /** Overrides the formatted min/max shown under the track. */
  endLabels?: readonly [string, string];
}) {
  // Dragging updates this control only. Persist/render the root once on commit;
  // CSS owns sizing, so there are no synchronous layout probes on each tick.
  const [draft, setDraft] = useState(draftValue);
  useEffect(() => setDraft(draftValue), [draftValue]);
  const id = useId();
  return (
    <Box
      sx={{
        pt: 1.5,
        pb: 0.5,
        '& + &': { borderTop: `1px solid ${tokens.border.hairline}` },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <Typography
          id={id}
          component="span"
          variant="body1"
          sx={{ fontWeight: 550 }}
        >
          {label}
        </Typography>
        <Help title={label}>{tooltip}</Help>
        <Typography
          component="output"
          sx={{
            ...badgeSx,
            ml: 'auto',
            minWidth: 56,
            justifyContent: 'center',
            borderRadius: `${tokens.radius.sm}px`,
            borderColor: tokens.border.accent,
            backgroundColor: tokens.surface.selected,
            color: colors.goldLight,
            fontSize: tokens.type.body,
            fontWeight: 650,
            flexShrink: 0,
          }}
        >
          {format(draft)}
        </Typography>
      </Box>
      <Slider
        aria-labelledby={id}
        getAriaValueText={format}
        min={min}
        max={max}
        step={step}
        value={draft}
        marks={directional ? [{ value: 0 }] : marks}
        track={directional ? false : 'normal'}
        onChange={(_, value) => setDraft(Number(value))}
        onChangeCommitted={(_, value) => onCommit(Number(value))}
        onBlur={() => onCommit(draft)}
      />
      <Box
        aria-hidden
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 1,
          color: colors.textMuted,
          mt: -0.75,
          '& > *': { fontSize: tokens.type.label },
        }}
      >
        {directional ? (
          <>
            <Typography component="span">← Perfection</Typography>
            <Typography component="span">Balanced</Typography>
            <Typography component="span">Completion →</Typography>
          </>
        ) : (
          <>
            <Typography component="span">
              {endLabels?.[0] ?? format(min)}
            </Typography>
            <Typography component="span">
              {endLabels?.[1] ?? format(max)}
            </Typography>
          </>
        )}
      </Box>
    </Box>
  );
});

const settingRowSx = {
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  minHeight: 52,
  py: 0.75,
  '& + .cb-setting-row': { borderTop: `1px solid ${tokens.border.hairline}` },
} as const;

function ToggleSetting({
  label,
  description,
  checked,
  onChange,
  help,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  help?: string;
}) {
  const id = useId();
  return (
    <Box className="cb-setting-row" sx={settingRowSx}>
      <Box
        component="label"
        htmlFor={id}
        sx={{ cursor: 'pointer', flex: 1, minWidth: 0 }}
      >
        <Typography
          component="span"
          variant="body1"
          sx={{ display: 'block', fontWeight: 550 }}
        >
          {label}
        </Typography>
        {description && (
          <Typography
            component="span"
            variant="body2"
            sx={{ display: 'block', color: colors.textMuted, mt: 0.125 }}
          >
            {description}
          </Typography>
        )}
      </Box>
      {help && <Help title={label}>{help}</Help>}
      <Switch
        id={id}
        checked={checked}
        onChange={(_, value) => onChange(value)}
      />
    </Box>
  );
}

const hasManualGeometry = () => getManualOverlayGeometry() !== null;

function PanelLayoutSetting() {
  const manual = useSyncExternalStore(
    subscribeOverlayGeometry,
    hasManualGeometry,
    hasManualGeometry,
  );
  return (
    <Box className="cb-setting-row" sx={{ ...settingRowSx, flexWrap: 'wrap' }}>
      <Box sx={{ flex: '1 1 260px', minWidth: 0 }}>
        <Typography
          component="span"
          variant="body1"
          sx={{ display: 'block', fontWeight: 550 }}
        >
          Panel position &amp; size
        </Typography>
        <Typography
          component="span"
          variant="body2"
          sx={{ display: 'block', color: colors.textMuted, mt: 0.125 }}
        >
          {manual
            ? 'Custom. Drag the header to move, the bottom-left corner to resize.'
            : 'Automatic: fits beside the game HUD. Drag the header or the bottom-left corner to customise.'}
        </Typography>
      </Box>
      <ActionButton
        startIcon={<RestartAlt sx={{ fontSize: 18 }} />}
        disabled={!manual}
        onClick={resetOverlayGeometry}
      >
        Reset layout
      </ActionButton>
    </Box>
  );
}

const BAND_END_LABELS = ['Auto', `${AMBITION_BAND_MAX} bands`] as const;

const TEXT_SCALE_OPTIONS = UI_TEXT_SCALES.map((scale) => ({
  id: String(scale),
  label: `${Math.round(scale * 100)}%`,
}));

/** Reused unchanged in the overlay dialog and the game's native mod options. */
export function SettingsBody({
  onSettingsChange,
  onSearchSettingsChange,
  version,
  playRuleCatalog,
}: SettingsPanelProps) {
  const settings = useSyncExternalStore(
    subscribeSettings,
    getSettings,
    getSettings,
  );
  const draftSettings = settings;
  const [exportStatus, setExportStatus] = useState('');
  const commit = useCallback(
    (patch: Partial<CraftBuddySettings>) => {
      const latest = getSettings();
      if (
        Object.entries(patch).every(
          ([key, value]) => latest[key as keyof CraftBuddySettings] === value,
        )
      )
        return;
      const next = saveSettings(patch);
      const searchChanged = SEARCH_SETTINGS.some((key) => key in patch);
      onSettingsChange?.(next);
      if (searchChanged) {
        onSearchSettingsChange?.(next);
      }
    },
    [onSettingsChange, onSearchSettingsChange],
  );
  const handleSliderCommit = (key: SearchSettingKey, value: number) =>
    commit({ [key]: value });
  const handleOvercraftAmbitionChange = (value: boolean) =>
    commit({ overcraftAmbition: value });
  const budgets = SEARCH_PRESET_BUDGETS;
  const activePreset =
    PRESETS.find(({ id }) =>
      Object.entries(budgets[id]).every(
        ([key, value]) => settings[key as keyof CraftBuddySettings] === value,
      ),
    )?.id ?? '';

  const exportSnapshot = async () => {
    const debug: unknown = (window as Window & { craftBuddyDebug?: unknown })
      .craftBuddyDebug;
    if (
      !debug ||
      typeof debug !== 'object' ||
      !('exportOptimizerReplaySnapshot' in debug) ||
      typeof debug.exportOptimizerReplaySnapshot !== 'function'
    ) {
      setExportStatus('No craft snapshot available.');
      return;
    }
    try {
      const result: unknown = await debug.exportOptimizerReplaySnapshot();
      const success =
        typeof result === 'object' &&
        result !== null &&
        (('copied' in result && result.copied === true) ||
          ('downloaded' in result && result.downloaded === true));
      setExportStatus(
        success
          ? 'Snapshot exported.'
          : 'No snapshot exported. Run a recommendation first.',
      );
    } catch {
      setExportStatus('Snapshot export failed.');
    }
  };

  return (
    <Box
      sx={{
        containerType: 'inline-size',
        color: colors.textPrimary,
        fontFamily: fonts.body,
        fontSize: tokens.type.body,
        lineHeight: tokens.lineHeight.body,
        fontVariantNumeric: 'tabular-nums',
        '& :focus-visible': focusRing,
        ...reducedMotionSx,
      }}
    >
      <SectionCard
        title="Search effort"
        subtitle="Maximum search time per turn. More effort may find a better plan, but takes longer."
      >
        <ChoiceGroup
          variant="segmented"
          label="Search effort"
          hideLabel
          value={activePreset}
          options={PRESETS.map(({ id, label }) => ({
            id,
            label,
            detail: `up to ${(budgets[id].searchTimeBudgetMs / 1000).toFixed(1)} s`,
          }))}
          onChange={(id) => commit(budgets[id as SearchPresetId])}
        />
        {!activePreset && (
          <Typography variant="body2" sx={{ color: colors.textMuted, mt: 1 }}>
            Custom search budget. Choose a preset to replace your advanced
            values.
          </Typography>
        )}
      </SectionCard>

      <SectionCard title="Craft goals">
        <ToggleSetting
          label="Aim for extra bands"
          checked={settings.overcraftAmbition}
          onChange={handleOvercraftAmbitionChange}
          help="Continue investing in extra stars and material refunds after the target tier is secured."
        />
        <SliderSetting
          label="Perfection band goal"
          tooltip={PERFECTION_BAND_GOAL_HELP}
          draftValue={draftSettings.perfectionBandGoal}
          min={0}
          max={AMBITION_BAND_MAX}
          marks
          format={formatAmbitionBands}
          endLabels={BAND_END_LABELS}
          onCommit={(value) => handleSliderCommit('perfectionBandGoal', value)}
        />
        <SliderSetting
          label="Completion band ceiling"
          tooltip={COMPLETION_BAND_CEILING_HELP}
          draftValue={draftSettings.completionBandCeiling}
          min={0}
          max={AMBITION_BAND_MAX}
          marks
          format={formatAmbitionBands}
          endLabels={BAND_END_LABELS}
          onCommit={(value) =>
            handleSliderCommit('completionBandCeiling', value)
          }
        />
        <SliderSetting
          label="Prefer perfection or completion"
          tooltip="Negative values favor perfection; positive values favor completion. Zero balances what the craft needs."
          draftValue={draftSettings.searchGoalPriorityBias}
          min={-100}
          max={100}
          step={SEARCH_GOAL_PRIORITY_BIAS_STEP}
          directional
          format={formatSearchGoalPriorityBias}
          onCommit={(value) =>
            handleSliderCommit('searchGoalPriorityBias', value)
          }
        />
      </SectionCard>

      <SectionCard title="Skill rules" subtitle="Saved for every craft.">
        <PlayRulesSection
          settings={settings}
          catalog={playRuleCatalog}
          onChange={commit}
        />
      </SectionCard>

      <SectionCard
        title="Appearance"
        subtitle="Text size applies to the panel, this dialog and tooltips."
      >
        <ChoiceGroup
          variant="segmented"
          label="Text size"
          value={String(settings.uiTextScale)}
          options={TEXT_SCALE_OPTIONS}
          onChange={(value) =>
            commit({ uiTextScale: Number(value) as UiTextScale })
          }
        />
        <Box sx={{ mt: 1 }}>
          <ToggleSetting
            label="Compact spacing"
            description="Denser layout with every action still available."
            checked={settings.compactMode}
            onChange={(compactMode) => commit({ compactMode })}
            help="Ctrl+Shift+M also toggles this."
          />
          <PanelLayoutSetting />
        </Box>
      </SectionCard>

      <SectionCard title="Panel content">
        <ToggleSetting
          label="Show crafting panel"
          description="Ctrl+Shift+C also shows or hides it."
          checked={settings.panelVisible}
          onChange={(panelVisible) => commit({ panelVisible })}
        />
        <ToggleSetting
          label="Show planned steps"
          checked={settings.showOptimalRotation}
          onChange={(showOptimalRotation) => commit({ showOptimalRotation })}
        />
        <ToggleSetting
          label="Show planned end state"
          checked={settings.showExpectedFinalState}
          onChange={(showExpectedFinalState) =>
            commit({ showExpectedFinalState })
          }
        />
        <ToggleSetting
          label="Show conditions"
          checked={settings.showForecastedConditions}
          onChange={(showForecastedConditions) =>
            commit({ showForecastedConditions })
          }
        />
        <Box sx={{ mt: 1.5 }}>
          <ChoiceGroup
            variant="pills"
            label="Other actions to list"
            value={String(settings.maxAlternatives)}
            options={[0, 1, 2, 3, 4, 5].map((value) => ({
              id: String(value),
              label: String(value),
            }))}
            onChange={(value) => commit({ maxAlternatives: Number(value) })}
          />
        </Box>
      </SectionCard>

      <DisclosureGroup>
        <Disclosure title="Advanced search">
          <Typography variant="body2" sx={{ color: colors.textMuted, mb: 1.5 }}>
            Presets are recommended. Depth, time, states and branches share one
            budget; raising one alone may not improve the result.
          </Typography>
          <ChoiceGroup
            variant="pills"
            label="Background workers"
            value={String(settings.searchThreads)}
            options={[
              { id: '1', label: '1' },
              { id: '2', label: '2' },
              { id: '4', label: '4' },
              { id: 'auto', label: 'Auto' },
            ]}
            onChange={(value) =>
              commit({
                searchThreads:
                  value === 'auto'
                    ? 'auto'
                    : value === '4'
                      ? 4
                      : value === '2'
                        ? 2
                        : 1,
              })
            }
          />
          <Box sx={{ mt: 1 }} />
          <SliderSetting
            label="Turns to look ahead"
            tooltip="Maximum turns in a plan. The other limits may stop the search earlier."
            draftValue={settings.lookaheadDepth}
            min={1}
            max={96}
            onCommit={(value) => handleSliderCommit('lookaheadDepth', value)}
          />
          <SliderSetting
            label="Time per turn"
            tooltip="Maximum search wait on this computer."
            draftValue={settings.searchTimeBudgetMs}
            min={100}
            max={10000}
            step={100}
            format={(value) => `${(value / 1000).toFixed(1)} s`}
            onCommit={(value) =>
              handleSliderCommit('searchTimeBudgetMs', value)
            }
          />
          <SliderSetting
            label="States to explore"
            tooltip="Maximum craft states the search can examine."
            draftValue={settings.searchMaxNodes}
            min={1000}
            max={SEARCH_MAX_NODES_LIMIT}
            step={1000}
            format={(value) => value.toLocaleString()}
            onCommit={(value) => handleSliderCommit('searchMaxNodes', value)}
          />
          <SliderSetting
            label="Branches to keep"
            tooltip="How many promising paths survive each search layer."
            draftValue={settings.searchBeamWidth}
            min={3}
            max={20}
            onCommit={(value) => handleSliderCommit('searchBeamWidth', value)}
          />
        </Disclosure>

        <Disclosure title="About & help">
          <Typography variant="body2">
            CraftBuddy {version ? `v${version.replace(/^v/, '')}` : ''}
          </Typography>
          <Typography
            variant="body2"
            sx={{ color: colors.textSecondary, my: 1 }}
          >
            Ctrl+Shift+C: show or hide · Ctrl+Shift+M: compact spacing ·
            Ctrl+Shift+Y: export snapshot
          </Typography>
          <Box
            sx={{
              display: 'flex',
              gap: 1.5,
              flexWrap: 'wrap',
              '& a': {
                color: colors.gold,
                fontSize: tokens.type.body,
                fontWeight: 600,
                textUnderlineOffset: '3px',
              },
            }}
          >
            <a
              href="https://discord.gg/gnyjqwxzC7"
              target="_blank"
              rel="noopener noreferrer"
            >
              Discord
            </a>
            <a
              href="https://github.com/lemon07r/AFNM-CraftBuddy"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
            <a
              href="https://steamcommunity.com/sharedfiles/filedetails/?id=3661729323"
              target="_blank"
              rel="noopener noreferrer"
            >
              Steam Workshop
            </a>
          </Box>
          <ActionButton sx={{ mt: 1.5 }} onClick={() => void exportSnapshot()}>
            Export craft snapshot
          </ActionButton>
          <Typography role="status" variant="body2" sx={{ mt: 0.5 }}>
            {exportStatus}
          </Typography>
        </Disclosure>
      </DisclosureGroup>
    </Box>
  );
}

export function SettingsPanel(props: SettingsPanelProps) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const openerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <IconButton
        ref={openerRef}
        aria-label="Open CraftBuddy settings"
        onClick={() => setOpen(true)}
      >
        <SettingsIcon sx={{ fontSize: 21 }} />
      </IconButton>
      <Dialog
        // MUI must hide only overlay siblings, never the game controls that
        // native auto-use automation still needs while settings are open.
        container={() =>
          openerRef.current?.closest<HTMLElement>('#craftbuddy-overlay') ??
          openerRef.current?.parentElement ??
          null
        }
        open={open}
        onClose={() => setOpen(false)}
        aria-labelledby={titleId}
        maxWidth={false}
        fullWidth
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape') {
            // Close help first, including a hovered tooltip whose button is not
            // focused. The existing capture still isolates Escape from the game.
            const openHelp = event.currentTarget.querySelectorAll(
              '[data-craftbuddy-help-open]',
            );
            if (openHelp.length) {
              event.preventDefault();
              event.stopPropagation();
              openHelp.forEach((help) =>
                help.dispatchEvent(new Event(HELP_DISMISS_EVENT)),
              );
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
        sx={{
          zIndex: uiLayers.dialog,
          // The host overlay is pointer-events:none; the dialog opts back in.
          pointerEvents: 'auto',
          ...reducedMotionSx,
          '& .MuiDialog-paper': {
            m: 2,
            maxHeight: 'calc(100dvh - 48px)',
            width: 'min(760px, calc(100vw - 32px))',
            fontFamily: fonts.body,
            overflow: 'hidden',
          },
        }}
      >
        <DialogTitle
          component="div"
          sx={{
            display: 'flex',
            gap: 1,
            alignItems: 'center',
            flexWrap: 'wrap',
            py: 1.75,
            px: 3,
            position: 'relative',
            flexShrink: 0,
            background:
              'linear-gradient(180deg, rgba(255,255,255,.04), rgba(255,255,255,0))',
            '&::after': {
              content: '""',
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              height: '1px',
              background: tokens.border.rule,
            },
          }}
        >
          <Box id={titleId} sx={{ flex: 1, minWidth: 160 }}>
            <PanelHeading>CraftBuddy</PanelHeading>
            <Typography
              component="span"
              sx={{
                display: 'block',
                mt: 0.25,
                color: colors.textMuted,
                fontSize: tokens.type.bodySm,
                fontWeight: 500,
              }}
            >
              Settings
            </Typography>
          </Box>
          {props.version && (
            <Box component="span" sx={{ ...badgeSx, color: colors.textMuted }}>
              v{props.version.replace(/^v/, '')}
            </Box>
          )}
          {props.safetyControl}
          <IconButton
            autoFocus
            aria-label="Close CraftBuddy settings"
            onClick={() => setOpen(false)}
          >
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent
          sx={{
            pt: '20px !important',
            px: 3,
            pb: 3,
            ...scrollbarSx,
          }}
        >
          <SettingsBody {...props} />
        </DialogContent>
      </Dialog>
    </>
  );
}
