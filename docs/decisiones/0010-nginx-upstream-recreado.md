# 0010 — nginx: resolver propio y upstream en variable para seguir al `api` recreado

- **Estado:** aceptada
- **Fecha:** 2026-11-30
- **Contexto de la tarea:** fase 1, ronda H2 (`odd/tasks/identity.md`, S34; hallazgo del rechequeo de H1)

## Decisión

`apps/web/nginx.conf` resuelve el servicio `api` **en cada petición** en lugar de una vez
al cargar el archivo:

```nginx
resolver 127.0.0.11 valid=10s ipv6=off;
resolver_timeout 5s;

location /api/ {
    set $api_upstream http://api:3000;
    proxy_pass $api_upstream$request_uri;
    ...
}
```

Tres piezas, y las tres hacen falta:

1. **`resolver`** con el DNS embebido de Docker (`127.0.0.11`), que es el que responde los
   nombres de servicio dentro de una red de Compose definida por el usuario. `valid=10s`
   acota cuánto se reutiliza una dirección ya resuelta: como mucho diez segundos de
   retraso tras un cambio de contenedor, en vez de nunca.
2. **El upstream en una variable** (`set $api_upstream …`). Con un `proxy_pass` literal,
   nginx resuelve el nombre **una sola vez**, cuando carga la configuración, y sigue
   marcando la IP del contenedor que existía al arrancar. Con una variable lo resuelve por
   petición y sigue la dirección nueva sin que nadie reinicie nada.
3. **`$request_uri`** junto a la variable: cuando `proxy_pass` lleva una variable, nginx
   deja de agregar el URI de la petición, así que sin esto toda llamada caería en `/`.
   `$request_uri` es camino más cadena de consulta, exactamente como llegó, sin
   re-codificar.

`resolver_timeout 5s` evita que una petición espere más que el propio `proxy` por un DNS
que no contesta, y `ipv6=off` porque la red de Compose del stack es IPv4: pedir registros
AAAA solo agrega una consulta que nunca se usa.

## El problema que cierra

En el rechequeo de H1 apareció que, después de reemplazar el contenedor `api` (un
`docker compose up -d` que recrea el servicio, o la API que muere y Compose la vuelve a
levantar con otra dirección), el panel respondía `502` en `/api` **hasta reiniciar `web`**.
El usuario final veía un panel roto con la API perfectamente viva. `depends_on` no lo
arregla: ordena el arranque, no vuelve a resolver una dirección ya guardada.

Se descartó **reiniciar `web`** como procedimiento: exige que alguien sepa que hay que
hacerlo, y justo en el momento en que la instalación ya está sirviendo. Se descartó un
bloque `upstream` con `server api:3000`: sin el parámetro `resolve` —que no está en todas
las versiones que publica `nginx:stable-alpine`— se resuelve igual una sola vez, con lo
que el síntoma queda idéntico y el archivo parece correcto. También se descartó fijar una
IP, propia o del contenedor: es exactamente el dato que cambia al recrearlo.

## Lo que no cambia

El `web` sigue siendo la única entrada HTTP: se conserva `proxy_set_header X-Real-IP
$remote_addr` (el freno de ingreso de S3 cuenta por ahí, y solo se cree ese encabezado
desde las redes de Compose, decisión 0006), `Host $http_host` —con puerto, para que el
control de origen siga comparando host **y** puerto—, `X-Forwarded-For`,
`X-Forwarded-Proto` y `proxy_http_version 1.1`. La API sigue sin publicar puerto en el
host.

## Prueba

`apps/api/src/platform/config/panel-proxy.spec.ts` lee el archivo sin necesitar un binario
de nginx y exige: la directiva `resolver` con `127.0.0.11` y `valid=<n>s`, `ipv6=off`, un
`proxy_pass` con variable y `$request_uri`, el upstream `api:3000`, el `X-Real-IP` y el
`Host` de siempre y que no quede ningún `proxy_pass` literal en el archivo. Corre en
`npm test`, así que volver al upstream literal rompe la suite en vez de romper la demo.

## Consecuencias

- Recrear `api` deja de necesitar tocar `web`: la primera petición después de los diez
  segundos de `valid` va al contenedor nuevo. Cambiar el nombre o el puerto del servicio
  sí exige editar `nginx.conf` y reconstruir `web`.
- La configuración depende del DNS de Docker: `127.0.0.11` existe en las redes definidas
  por el usuario que crea Compose, que es donde corre este `web`. Servir el mismo archivo
  fuera de Compose (un nginx nativo, Kubernetes) exige cambiar el `resolver` por el del
  entorno; el resto del bloque no cambia.
- **Revisión:** si algún día hay más de una réplica de `api`, el DNS del servicio devuelve
  más de una dirección y este bloque la consulta en cada petición; lo que habría que
  revisar entonces es el estado de admisión en memoria de la decisión 0009, no el proxy.
