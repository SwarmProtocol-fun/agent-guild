/**
 * Glyph — Draws the emoji that config tables use as icon keys (📋, 🤖, …) as
 * line icons, so they match the rest of the UI and follow the text colour.
 * Anything unmapped (e.g. a publisher's own emoji) renders as is.
 */
import {
  AlarmClock, Archive, ArchiveRestore, Banknote, BarChart3, BookOpen, Bot, Box, Brain, Briefcase, Calendar, Camera,
  CircleCheck, CircleX, ClipboardList, Clock, Coins, Dot, FileText, Flag, FlaskConical, Folder, Gavel, Globe, Handshake,
  Hash, Inbox, LifeBuoy, Link2, Lock, Mail, Map as MapIcon, Megaphone, MessageSquare, Microscope, Package, Palette,
  Paperclip, Pause, Pencil, Play, Plug, Plus, Puzzle, Radio, Repeat, Rocket, RotateCw, Ban, Scale, ScrollText, Search,
  Send, Settings2, Shield, ShoppingCart, Star, Target, Timer, Trash2, TrendingUp, TriangleAlert, Trophy, User,
  UserPlus, Users, Wrench, Zap, CircleQuestionMark, Split, SquareTerminal, Tag, OctagonX, Upload, Hourglass, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  "📋": ClipboardList, "🤖": Bot, "🎯": Target, "✅": CircleCheck, "❌": CircleX, "💼": Briefcase, "🚀": Rocket,
  "💰": Coins, "💸": Banknote, "💵": Banknote, "📁": Folder, "📢": Megaphone, "🔄": RotateCw, "🔁": Repeat,
  "👤": User, "👥": Users, "👋": UserPlus, "🤝": Handshake, "⚙": Settings2, "🔧": Wrench, "⏰": AlarmClock,
  "⏱": Timer, "🕐": Clock, "⚡": Zap, "📊": BarChart3, "📈": TrendingUp, "📌": Dot, "📨": Inbox, "📥": ArchiveRestore,
  "📎": Paperclip, "📦": Package, "💾": Archive, "📡": Radio, "💬": MessageSquare, "✉": Mail, "✈": Send, "📝": FileText,
  "✏": Pencil, "📜": ScrollText, "📓": BookOpen, "🧠": Brain, "🔍": Search, "🛡": Shield, "🔐": Lock, "🔒": Lock,
  "🌐": Globe, "🧩": Puzzle, "🔌": Plug, "🗑": Trash2, "🚫": Ban, "🚩": Flag, "⚖": Scale, "🔨": Gavel, "🚨": TriangleAlert,
  "⚠": TriangleAlert, "🔗": Link2, "⭐": Star, "🏆": Trophy, "📅": Calendar, "📷": Camera, "🗺": MapIcon, "➕": Plus,
  "▶": Play, "⏸": Pause, "🧪": FlaskConical, "🔬": Microscope, "🎨": Palette, "🛟": LifeBuoy, "🛒": ShoppingCart, "#": Hash,
  "↩": RotateCw, "🎁": Box, "❓": CircleQuestionMark, "🔀": Split, "💻": SquareTerminal, "🏷": Tag, "🛑": OctagonX, "📤": Upload, "⏳": Hourglass,
};

/** Connection states are a coloured dot, not an icon. */
const DOTS: Record<string, string> = {
  "🟢": "bg-emerald-500",
  "🔴": "bg-red-500",
};

export function Glyph({ icon, className }: { icon: string; className?: string }) {
  const key = icon.replace(/\uFE0F/g, "");
  if (DOTS[key]) {
    return <span aria-hidden="true" className={cn("inline-block h-2 w-2 shrink-0 rounded-full align-middle", DOTS[key], className)} />;
  }
  const Icon = ICONS[key];
  if (!Icon) return <span aria-hidden="true" className={className}>{icon}</span>;
  return <Icon aria-hidden="true" strokeWidth={1.75} className={cn("inline-block h-[1.15em] w-[1.15em] shrink-0 align-[-0.2em]", className)} />;
}
