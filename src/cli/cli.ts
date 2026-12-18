import { parseArgs } from 'node:util';
import { loadConfig } from '../core/config.ts';
import { appendEntry, readEntries, type Entry } from '../core/entries.ts';
import { clearTimer, elapsedFields, readTimer } from '../core/timer.ts';

const HELP = `Hourlog - registro de horas

Uso:
  hourlog add --titulo "..." --descripcion "..." --minutos N [opciones]
  hourlog stop --titulo "..." --descripcion "..." [opciones]
  hourlog validate

Opciones de add:
  --fecha AAAA-MM-DD   (por defecto, hoy)
  --inicio HH:MM --fin HH:MM   (si no das --minutos, se calcula de aquí)
  --referencia "..."   issue, ticket, URL...
  --categoria "..."    por defecto: código

Opciones de stop (cierra el cronómetro que la persona inició en VS Code):
  Los minutos, la fecha y las horas de inicio y fin salen del cronómetro; no los indiques.
  Acepta --referencia y --categoria. Falla si no hay un cronómetro en marcha.

Opciones generales:
  --file RUTA   CSV a usar (por defecto, el de .hourlog.json)
  --person NOMBRE   (por defecto, el de .hourlog.local.json; si no existe, git user.name)

Las entradas de este comando siempre se crean con con_agente=si y estado=propuesta:
la persona debe confirmarlas desde la extensión. No edites el CSV a mano.`;

const pad = (n: number) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      titulo: { type: 'string' },
      descripcion: { type: 'string' },
      minutos: { type: 'string' },
      fecha: { type: 'string' },
      inicio: { type: 'string' },
      fin: { type: 'string' },
      referencia: { type: 'string' },
      categoria: { type: 'string' },
      file: { type: 'string' },
      person: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (!command || values.help) return console.log(HELP);

  const config = loadConfig(process.cwd(), { file: values.file, person: values.person });

  if (command === 'validate') {
    const { entries, errors } = readEntries(config.file, config.categories);
    if (errors.length) fail(`${config.file}\n${errors.join('\n')}`);
    return console.log(`OK: ${entries.length} entradas válidas en ${config.file}`);
  }

  if (command === 'stop') {
    const timer = readTimer(config.root);
    if (!timer) {
      fail('no hay un cronómetro en marcha. La persona debe iniciarlo en VS Code (Hourlog: Iniciar cronómetro). Si no lo hizo, usa "add" con --minutos.');
    }
    const entry: Entry = {
      ...elapsedFields(timer.start),
      titulo: values.titulo ?? '',
      descripcion: values.descripcion ?? '',
      referencia: values.referencia ?? '',
      categoria: values.categoria ?? config.categories[0],
      con_agente: 'si',
      estado: 'propuesta',
    };
    try {
      const saved = appendEntry(config.file, entry, config.categories);
      clearTimer(config.root); // solo si se guardó: si falla la validación, el cronómetro sigue en marcha
      console.log(
        `Cronómetro cerrado. Propuesta registrada en ${config.file}: ${saved.minutos} min (${saved.inicio}-${saved.fin}), "${saved.titulo}". Pendiente de confirmación.`,
      );
    } catch (e) {
      fail(`${(e as Error).message}\nEl cronómetro sigue en marcha: corrige los datos y repite el comando.`);
    }
    return;
  }

  if (command === 'add') {
    let minutos = values.minutos !== undefined ? Number(values.minutos) : NaN;
    const inicio = values.inicio ?? '';
    const fin = values.fin ?? '';
    if (Number.isNaN(minutos) && inicio && fin) {
      minutos = toMin(fin) - toMin(inicio);
      if (minutos <= 0) minutos += 1440;
    }
    if (Number.isNaN(minutos)) fail('indica --minutos (o --inicio y --fin).');
    const entry: Entry = {
      fecha: values.fecha ?? today(),
      minutos,
      inicio,
      fin,
      titulo: values.titulo ?? '',
      descripcion: values.descripcion ?? '',
      referencia: values.referencia ?? '',
      categoria: values.categoria ?? config.categories[0],
      con_agente: 'si',
      estado: 'propuesta',
    };
    try {
      const saved = appendEntry(config.file, entry, config.categories);
      console.log(`Propuesta registrada en ${config.file}: ${saved.minutos} min, "${saved.titulo}". Pendiente de confirmación.`);
    } catch (e) {
      fail((e as Error).message);
    }
    return;
  }

  fail(`comando desconocido "${command}".\n\n${HELP}`);
}

try {
  main();
} catch (e) {
  fail((e as Error).message);
}
