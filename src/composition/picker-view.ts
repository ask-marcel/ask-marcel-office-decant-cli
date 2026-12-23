import {
  renderChangeFile,
  renderChannelPicker,
  renderLibraryPicker,
  renderPeopleByOrder,
  renderPeopleNotTaken,
  renderProblemFile,
  renderReportPointer,
  renderSinceQuestion,
  renderSinceRefused,
  renderNotComplete,
  renderListsRefused,
  renderSitePicker,
  renderSourceFailed,
  renderSourceSeconds,
  renderStillFresh,
  renderSummary,
} from '../presenter/render-picker.ts';
import type { PickerView } from '../use-cases/ports/picker-view.ts';

// The presenter's words, handed to the run through its port.
export const pickerView: PickerView = {
  sitePicker: renderSitePicker,
  libraryPicker: renderLibraryPicker,
  channelPicker: renderChannelPicker,
  summary: renderSummary,
  sourceFailed: renderSourceFailed,
  sourceSeconds: renderSourceSeconds,
  peopleByOrder: renderPeopleByOrder,
  peopleNotTaken: renderPeopleNotTaken,
  reportPointer: renderReportPointer,
  sinceQuestion: renderSinceQuestion,
  sinceRefused: renderSinceRefused,
  notComplete: renderNotComplete,
  listsRefused: renderListsRefused,
  stillFresh: renderStillFresh,
  changeFile: renderChangeFile,
  problemFile: renderProblemFile,
};
