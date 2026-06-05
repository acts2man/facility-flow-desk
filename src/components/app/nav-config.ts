import {
  LayoutDashboard, AlertTriangle, Users, LayoutGrid, ClipboardList, History, MapPin, Activity,
  UserPlus, GitBranch, Shuffle, BedDouble,
  Building2, DoorOpen, FileText, Handshake, BadgeCheck,
  CalendarDays, Clock, CalendarOff, Banknote,
  FileSpreadsheet, Tags, Contact, Receipt, CreditCard, Repeat, FlaskConical,
  AlertCircle, ArrowLeftRight, Tag, Landmark, BarChart3,
  FolderOpen, FileStack, LayoutTemplate,
  PieChart,
  type LucideIcon,
} from "lucide-react";

export type NavItem = { label: string; to: string; icon: LucideIcon };
export type NavGroup = {
  label?: string;
  icon?: LucideIcon;
  badge?: string;
  items: NavItem[];
};

export const navGroups: NavGroup[] = [
  { items: [{ label: "Dashboard", to: "/", icon: LayoutDashboard }] },
  {
    label: "Alerts",
    icon: AlertTriangle,
    badge: "1047",
    items: [
      { label: "All Alerts", to: "/alerts", icon: AlertTriangle },
      { label: "Billing Alerts", to: "/alerts/billing", icon: AlertCircle },
      { label: "Compliance Alerts", to: "/alerts/compliance", icon: AlertCircle },
      { label: "Collections", to: "/alerts/collections", icon: AlertCircle },
    ],
  },
  {
    label: "Placement",
    items: [
      { label: "Leads", to: "/leads", icon: UserPlus },
      { label: "Pipeline", to: "/pipeline", icon: GitBranch },
      { label: "Matching", to: "/matching", icon: Shuffle },
      { label: "Occupancy", to: "/occupancy", icon: BedDouble },
    ],
  },
  {
    label: "Residents",
    items: [
      { label: "Directory", to: "/residents", icon: Users },
      { label: "Command Center", to: "/command-center", icon: LayoutGrid },
      { label: "Admissions", to: "/admissions", icon: ClipboardList },
      { label: "Move History", to: "/move-history", icon: History },
      { label: "Who Is Where", to: "/who-is-where", icon: MapPin },
      { label: "Hospitalized", to: "/hospitalized", icon: Activity },
    ],
  },
  {
    label: "Facilities",
    items: [
      { label: "Care Homes", to: "/facilities", icon: Building2 },
      { label: "Room Management", to: "/rooms", icon: DoorOpen },
      { label: "Bed Lease", to: "/bed-lease", icon: FileText },
      { label: "Partner Facilities", to: "/partners", icon: Handshake },
      { label: "Licensing & Compliance", to: "/licensing", icon: BadgeCheck },
    ],
  },
  {
    label: "Workforce",
    items: [
      { label: "Staff Directory", to: "/staff", icon: Users },
      { label: "Scheduling", to: "/scheduling", icon: CalendarDays },
      { label: "Time Clock", to: "/time-clock", icon: Clock },
      { label: "PTO", to: "/pto", icon: CalendarOff },
      { label: "Payroll & Disbursements", to: "/disbursements", icon: Banknote },
    ],
  },
  {
    label: "Billing",
    items: [
      { label: "Billing Profiles", to: "/billing-profiles", icon: FileSpreadsheet },
      { label: "Payer Aliases", to: "/payer-aliases", icon: Tags },
      { label: "Billing Contacts", to: "/billing-contacts", icon: Contact },
      { label: "Rates & Fees", to: "/rates", icon: Receipt },
      { label: "Invoices", to: "/invoices", icon: FileText },
      { label: "Payments", to: "/payments", icon: CreditCard },
      { label: "Invoice Automation", to: "/automation", icon: Repeat },
      { label: "Test Billing Run", to: "/test-billing-run", icon: FlaskConical },
    ],
  },
  {
    label: "Finance",
    items: [
      { label: "Collections", to: "/collections", icon: AlertCircle },
      { label: "Transactions", to: "/transactions", icon: ArrowLeftRight },
      { label: "Expense Coding", to: "/expense-coding", icon: Tag },
      { label: "Bank Accounts", to: "/bank-accounts", icon: Landmark },
      { label: "Finance Reports", to: "/finance-reports", icon: BarChart3 },
    ],
  },
  {
    label: "Documents",
    icon: FolderOpen,
    items: [
      { label: "Document Library", to: "/documents", icon: FolderOpen },
      { label: "Admissions Packets", to: "/admissions-packets", icon: FileStack },
      { label: "Templates", to: "/templates", icon: LayoutTemplate },
    ],
  },
  {
    items: [
      { label: "Reports", to: "/reports", icon: PieChart },
    ],
  },
];
