import { useState, useRef, useMemo, useEffect } from 'react';
import { initialPicker, reportItems, pickerModel, reportLanguage, todayStamp, type PickerProps, type ReportSource } from './reportPicker';

export function useReportPicker<T extends ReportSource>(props: PickerProps<T>) {
  const [state, update] = useState(() => initialPicker(props));
  const lock = useRef(false);
  const day = todayStamp();
  const labels = state.previewIds ? props.language : reportLanguage(props.uiLanguage);
  const rows = useMemo(() => reportItems(props, state.scope, labels, day),
    [props.rows, props.plans, props.planId, props.planName, props.hasPhoto, props.includeArchived, state.scope, labels, day]);
  useEffect(() => {
    if (props.selectionRef) props.selectionRef.current = state.snapshot;
  }, [props.selectionRef, state.snapshot]);
  return pickerModel(props, state, update, lock, rows);
}
