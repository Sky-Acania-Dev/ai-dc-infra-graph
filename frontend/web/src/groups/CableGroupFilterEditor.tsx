import { useEffect, useState } from "react";
import { fetchCableFilterOptions, previewCableGroupFilter, type SaveEntityGroupPayload } from "../api";
import type { EntityGroupRecord } from "../types";
import { cableFilterProblem, cableGroupDefinition, emptyCableGroupFilter, hallShortcuts,
  type CableFilterOptions, type CableFilterPreview, type CableGroupFilter, type RackEndpointFilter } from "./cableGroupFilters";

type Props = { projectUid: string; group?: EntityGroupRecord; disabled?: boolean; mapSelectedRackUids?: string[];
  onSave: (payload: SaveEntityGroupPayload) => Promise<void>; onCancel: () => void };

export function CableGroupFilterEditor({projectUid, group, disabled = false, mapSelectedRackUids = [], onSave, onCancel}: Props) {
  const definition = group ? cableGroupDefinition(group) : null;
  const [name, setName] = useState(group?.name ?? "");
  const [description, setDescription] = useState(group?.description ?? "");
  const [useFilters, setUseFilters] = useState(Boolean(definition) || !group);
  const [filters, setFilters] = useState<CableGroupFilter>(() => definition?.filter ?? emptyCableGroupFilter());
  const [autoUpdate, setAutoUpdate] = useState(definition?.auto_update ?? false);
  const [options, setOptions] = useState<CableFilterOptions | null>(null);
  const [preview, setPreview] = useState<CableFilterPreview | null>(null);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [busy, setBusy] = useState(false);
  const problem = useFilters ? cableFilterProblem(filters) : null;

  useEffect(() => {
    const controller = new AbortController();
    setOptions(null); setError("");
    fetchCableFilterOptions(projectUid, controller.signal).then(value => {if (!controller.signal.aborted) setOptions(value);}).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason.message ?? reason));
    });
    return () => controller.abort();
  }, [projectUid]);

  useEffect(() => {
    const controller = new AbortController();
    setPreview(null); setPreviewError("");
    if (!useFilters || problem) return () => controller.abort();
    const timer = setTimeout(() => {
      previewCableGroupFilter(projectUid, filters, group?.uid, controller.signal).then(value => {if (!controller.signal.aborted) setPreview(value);}).catch(reason => {
        if (!controller.signal.aborted) setPreviewError(String(reason.message ?? reason));
      });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [projectUid, filters, group?.uid, useFilters, problem]);

  async function submit() {
    if (busy || disabled || !name.trim() || problem || useFilters && !preview) return;
    setBusy(true); setError("");
    try {
      await onSave({name: name.trim(), description: description.trim(),
        ...(useFilters ? {cable_filter: filters, auto_update: autoUpdate} : {})});
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  return <form className="cable-group-filter-editor" onSubmit={event => {event.preventDefault(); void submit();}} aria-label={group ? `Edit ${group.name}` : "Create cable group"}>
    <fieldset disabled={busy || disabled}>
      <label>Group name<input required value={name} onChange={event => setName(event.target.value)} placeholder="e.g. DH1 fiber to distribution" /></label>
      <label>Description<textarea rows={2} value={description} onChange={event => setDescription(event.target.value)} /></label>
      {!definition && <label className="group-filter-check"><input type="checkbox" checked={useFilters} onChange={event => setUseFilters(event.target.checked)} />Use cable filters</label>}
      {useFilters && <>
        {!definition && group && <p className="group-filter-help">Applying filters replaces this group’s current base membership.</p>}
        {!options && !error && <p role="status">Loading racks and cable types…</p>}
        {options && <>
          <EndpointEditor label="From" value={filters.from_endpoint} options={options} mapSelectedRackUids={mapSelectedRackUids} onChange={value => setFilters(current => ({...current, from_endpoint: value}))} />
          <EndpointEditor label="To" value={filters.to_endpoint} options={options} mapSelectedRackUids={mapSelectedRackUids} onChange={value => setFilters(current => ({...current, to_endpoint: value}))} />
          <ChoiceList label="Cable types" choices={options.cable_types.map(value => ({value, label: value}))} selected={filters.cable_types}
            emptyLabel="All cable types" onChange={values => setFilters(current => ({...current, cable_types: values}))} />
        </>}
        <label className="group-filter-check"><input type="checkbox" checked={filters.direction === "either"}
          onChange={event => setFilters(current => ({...current, direction: event.target.checked ? "either" : "a_to_z"}))} />Match either direction</label>
        {filters.direction === "a_to_z" && <p className="group-filter-help">From matches the cable’s A end; To matches its Z end.</p>}
        <label className="group-filter-switch"><input type="checkbox" role="switch" aria-label="Auto-update membership" checked={autoUpdate} onChange={event => setAutoUpdate(event.target.checked)} />Auto-update</label>
        <p className="group-filter-help">{autoUpdate ? "Refresh matching cables automatically, about every 30 seconds." : "Membership changes when you apply filters."} Individual additions and removals are kept when filters are applied or refreshed.</p>
        <div className="group-filter-preview" role="status" aria-live="polite">
          {problem ?? (preview ? `${preview.matching_cable_count.toLocaleString()} matching cables · ${preview.member_count.toLocaleString()} group members after applying` : previewError || "Counting matching cables…")}
          {preview && (preview.included_count > 0 || preview.excluded_count > 0) && <small>{preview.included_count} individual additions · {preview.excluded_count} individual exclusions</small>}
        </div>
      </>}
      {error && <p role="alert" className="group-filter-error">{error}</p>}
      <div className="entity-group-actions">
        <button type="submit" disabled={!name.trim() || Boolean(problem) || useFilters && (!options || !preview || Boolean(previewError))}>
          {busy ? "Saving…" : useFilters ? group ? "Apply filters & save" : "Create group from filters" : group ? "Save details" : "Create empty group"}
        </button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}

export function EndpointEditor({label, value, options, mapSelectedRackUids = [], onChange}: {label: string; value: RackEndpointFilter; options: CableFilterOptions; mapSelectedRackUids?: string[]; onChange: (value: RackEndpointFilter) => void}) {
  const halls = hallShortcuts(options.racks);
  const scope = value.kind === "hall" ? `hall:${value.hall_id}` : value.kind;
  const availableRackUids = new Set(options.racks.map(rack => rack.uid));
  const selectedMapRacks = [...new Set(mapSelectedRackUids)].filter(uid => availableRackUids.has(uid));
  return <fieldset className="group-filter-endpoint"><legend>{label} racks</legend>
    <label className="group-filter-scope">Rack scope<select aria-label={`${label} rack scope`} value={scope} onChange={event => {
      const next = event.target.value;
      onChange({...value, kind: next.startsWith("hall:") ? "hall" : next as "all" | "racks", hall_id: next.startsWith("hall:") ? next.slice(5) : ""});
    }}>
      <option value="all">All racks</option>
      {halls.map(hall => <option key={hall} value={`hall:${hall}`}>Racks in {hall}</option>)}
      {value.kind === "hall" && !halls.includes(value.hall_id) && <option value={scope}>Racks in {value.hall_id} (unavailable)</option>}
      <option value="racks">Choose racks…</option>
    </select></label>
    <button type="button" disabled={!selectedMapRacks.length} aria-label={`Add selected map racks to ${label}`} onClick={() => {
      if (!selectedMapRacks.length) return;
      onChange({...value, kind: "racks", hall_id: "", rack_uids: [...new Set([...(value.kind === "racks" ? value.rack_uids : []), ...selectedMapRacks])]});
    }}>Add map selection ({selectedMapRacks.length})</button>
    <p className="group-filter-help">Select racks on the map, then add them here. Use Multi to select several racks.</p>
    {value.kind === "racks" && <ChoiceList label={`${label} selected racks`} choices={options.racks.map(rack => ({value: rack.uid, label: `${rack.rack_id} · ${rack.hall_id}`}))}
      selected={value.rack_uids} emptyLabel="Choose one or more racks" onChange={rack_uids => onChange({...value, rack_uids})} />}
    <details><summary>{label} device type (optional){value.device_types.length ? ` · ${value.device_types.length} selected` : ""}</summary>
      <p className="group-filter-help">Match the cable endpoint’s device type / model.</p>
      <ChoiceList label={`${label} device types`} choices={options.device_types.map(type => ({value: type, label: type}))} selected={value.device_types}
        emptyLabel="All device types" onChange={device_types => onChange({...value, device_types})} />
    </details>
  </fieldset>;
}

export function ChoiceList({label, choices, selected, emptyLabel, onChange}: {label: string; choices: Array<{value: string; label: string}>; selected: string[]; emptyLabel: string; onChange: (values: string[]) => void}) {
  const [search, setSearch] = useState("");
  const known = new Set(choices.map(choice => choice.value));
  const allChoices = [...choices, ...selected.filter(value => !known.has(value)).map(value => ({value, label: `${value} (unavailable)`}))];
  const visible = allChoices.filter(choice => `${choice.label} ${choice.value}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="group-filter-choices" role="group" aria-label={label}>
    <div className="group-filter-choice-heading"><strong>{label}</strong><span>{selected.length ? `${selected.length} selected` : emptyLabel}</span>
      {selected.length > 0 && <button type="button" onClick={() => onChange([])} aria-label={`Clear ${label.toLowerCase()}`}>Clear</button>}
    </div>
    {allChoices.length > 8 && <input aria-label={`Search ${label.toLowerCase()}`} type="search" placeholder="Search…" value={search} onChange={event => setSearch(event.target.value)} />}
    <div className="group-filter-choice-list">{visible.map(choice => <label key={choice.value}><input type="checkbox" checked={selected.includes(choice.value)}
      onChange={event => onChange(event.target.checked ? [...selected, choice.value] : selected.filter(value => value !== choice.value))} />{choice.label}</label>)}
      {!visible.length && <small>No matching options.</small>}
    </div>
  </div>;
}
