// Carpetas iniciales según el rubro. La descripción es lo que lee la IA para decidir dónde va cada cliente.
const PERSONAL = { nombre: 'Personal y otros', emoji: '👤', color: '#94a3b8',
  descripcion: 'Familia, amigos, conversaciones que no son de trabajo, publicidad o números equivocados.' };
const PROVEEDORES = { nombre: 'Proveedores', emoji: '🏭', color: '#0ea5e9',
  descripcion: 'Le venden materiales, repuestos, equipos o servicios al negocio.' };

const RUBROS = {
  tecnico: {
    etiqueta: 'Servicio técnico / reparaciones',
    carpetas: [
      { nombre: 'Nuevos', emoji: '🆕', color: '#f59e0b',
        descripcion: 'Escribieron por primera vez o preguntan por un trabajo y todavía no tienen cotización.' },
      { nombre: 'Cotización enviada', emoji: '📝', color: '#8b5cf6',
        descripcion: 'Ya se les pasó precio o presupuesto y falta que acepten.' },
      { nombre: 'Trabajo en curso', emoji: '🔧', color: '#2563eb',
        descripcion: 'Aceptaron: el trabajo está agendado, en ejecución o esperando repuestos.' },
      { nombre: 'Por cobrar', emoji: '💰', color: '#dc2626',
        descripcion: 'Trabajo terminado o avanzado con pago pendiente, saldo o adelanto por cobrar.' },
      { nombre: 'Clientes frecuentes', emoji: '⭐', color: '#16a34a',
        descripcion: 'Ya se les hizo un trabajo y está todo pagado; vuelven seguido o pueden necesitar mantenimiento.' },
      PROVEEDORES, PERSONAL,
    ],
  },
  salud: {
    etiqueta: 'Salud / consultorio',
    carpetas: [
      { nombre: 'Consultas nuevas', emoji: '🆕', color: '#f59e0b',
        descripcion: 'Preguntan por servicios, precios u horarios y aún no agendan.' },
      { nombre: 'Cita agendada', emoji: '📅', color: '#2563eb',
        descripcion: 'Tienen una cita próxima confirmada.' },
      { nombre: 'En tratamiento', emoji: '🩺', color: '#16a34a',
        descripcion: 'Pacientes que están llevando sesiones o un tratamiento.' },
      { nombre: 'Alta o seguimiento', emoji: '✅', color: '#0d9488',
        descripcion: 'Terminaron el tratamiento o hace tiempo que no vienen; conviene hacerles seguimiento.' },
      PROVEEDORES, PERSONAL,
    ],
  },
  general: {
    etiqueta: 'Negocio en general',
    carpetas: [
      { nombre: 'Nuevos', emoji: '🆕', color: '#f59e0b', descripcion: 'Primer contacto o consultas sin propuesta todavía.' },
      { nombre: 'Cotización enviada', emoji: '📝', color: '#8b5cf6', descripcion: 'Se envió precio o propuesta y falta respuesta.' },
      { nombre: 'Clientes', emoji: '🤝', color: '#16a34a', descripcion: 'Ya compraron o contrataron.' },
      { nombre: 'Por cobrar', emoji: '💰', color: '#dc2626', descripcion: 'Deben un pago o saldo.' },
      PROVEEDORES, PERSONAL,
    ],
  },
};

module.exports = { RUBROS };
