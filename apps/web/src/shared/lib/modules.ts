import {
  ChartColumn,
  House,
  IdCard,
  Landmark,
  Package,
  Settings,
  ShoppingCart,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

/**
 * The ten modules of the navigation plan (`docs/plan.md`, section 5): the menu
 * follows the work, not the database tables. Every module appears here once;
 * the sidebar, the mobile drawer and the router all read this list.
 */
export type ModuleId =
  | 'inicio'
  | 'vender'
  | 'inventario'
  | 'compras'
  | 'clientes'
  | 'dinero'
  | 'personal'
  | 'contabilidad-fisco'
  | 'reportes'
  | 'ajustes';

export interface AppModule {
  readonly id: ModuleId;
  /** Menu label and page title, in Spanish. */
  readonly label: string;
  /** Route path; `/` is Inicio. */
  readonly path: string;
  /** One neutral sentence describing what the module will do. */
  readonly summary: string;
  readonly icon: LucideIcon;
}

export const APP_MODULES: readonly AppModule[] = [
  {
    id: 'inicio',
    label: 'Inicio',
    path: '/',
    summary: 'Resumen del negocio y de las tareas que esperan por ti.',
    icon: House,
  },
  {
    id: 'vender',
    label: 'Vender',
    path: '/vender',
    summary: 'Punto de venta: cobros, turnos de caja y comprobantes.',
    icon: ShoppingCart,
  },
  {
    id: 'inventario',
    label: 'Inventario',
    path: '/inventario',
    summary: 'Productos, existencias por almacén y movimientos de stock.',
    icon: Package,
  },
  {
    id: 'compras',
    label: 'Compras',
    path: '/compras',
    summary: 'Proveedores, órdenes de compra y recepción de mercancía.',
    icon: Truck,
  },
  {
    id: 'clientes',
    label: 'Clientes',
    path: '/clientes',
    summary: 'Clientes, facturas y cuentas por cobrar.',
    icon: Users,
  },
  {
    id: 'dinero',
    label: 'Dinero',
    path: '/dinero',
    summary: 'Cajas, cuentas, depósitos y tasas de cambio.',
    icon: Wallet,
  },
  {
    id: 'personal',
    label: 'Personal',
    path: '/personal',
    summary: 'Trabajadores, asistencia, pagos y retenciones.',
    icon: IdCard,
  },
  {
    id: 'contabilidad-fisco',
    label: 'Contabilidad y fisco',
    path: '/contabilidad-fisco',
    summary: 'Nomenclador, asientos, impuestos y calendario de obligaciones.',
    icon: Landmark,
  },
  {
    id: 'reportes',
    label: 'Reportes',
    path: '/reportes',
    summary: 'Ventas, márgenes, inventario y flujo de caja.',
    icon: ChartColumn,
  },
  {
    id: 'ajustes',
    label: 'Ajustes',
    path: '/ajustes',
    summary: 'Empresa, sucursales, usuarios, roles y respaldos.',
    icon: Settings,
  },
];

export const MODULES: Readonly<Record<ModuleId, AppModule>> = Object.fromEntries(
  APP_MODULES.map((appModule) => [appModule.id, appModule]),
) as Record<ModuleId, AppModule>;
