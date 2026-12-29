// Times of day, the same everywhere (asked 2026-12-29: "the 24-hour time stamp is kind of weird, it's hard to follow").

/// "5:29 PM"
String clock(DateTime t) => '${t.hour % 12 == 0 ? 12 : t.hour % 12}:${t.minute.toString().padLeft(2, '0')} ${t.hour < 12 ? 'AM' : 'PM'}';

const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const _weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/// "Today", "Yesterday", "Monday", then "Dec 12" (with the year when it isn't this one).
String dayName(DateTime t, [DateTime? at]) {
  final now = at ?? DateTime.now();
  final days = DateTime.utc(now.year, now.month, now.day).difference(DateTime.utc(t.year, t.month, t.day)).inDays;
  if (days <= 0) return 'Today';
  if (days == 1) return 'Yesterday';
  if (days < 7) return _weekdays[t.weekday - 1];
  return '${_months[t.month - 1]} ${t.day}${t.year != now.year ? ', ${t.year}' : ''}';
}

/// When a note was added, for the line above its title: "12 min ago · 2:41 PM", "Yesterday, 2:41 PM", "Monday, 2:41 PM", "Dec 12".
/// Under a heading with the day ([underDay]) an earlier one says only the time.
String addedLine(String? iso, {DateTime? at, bool underDay = false}) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  final now = at ?? DateTime.now(), d = now.difference(t), day = dayName(t, now);
  if (day == 'Today') return '${d.inMinutes < 1 ? 'Just now' : d.inHours < 1 ? '${d.inMinutes} min ago' : '${d.inHours} h ago'} · ${clock(t)}';
  if (underDay) return clock(t);
  return day == 'Yesterday' || _weekdays.contains(day) ? '$day, ${clock(t)}' : day;
}
