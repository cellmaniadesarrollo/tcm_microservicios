import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import fastifyCors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { join } from 'path';
import { RpcToHttpInterceptor } from './common/interceptors/rpc-to-http.interceptor';
import multipart from '@fastify/multipart';

async function bootstrap() {
  const isProduction = process.env.NODE_ENV === 'production';

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      logger: {
        level: isProduction ? 'info' : 'debug', // menos verbose en prod
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: !isProduction,           // sin colores en prod (logs más limpios)
            translateTime: 'yyyy-mm-dd HH:MM:ss',
            singleLine: true,
            ignore: 'pid,hostname',
          },
        },
      },
      // Muy importante cuando hay proxy delante (Nginx, ALB, CloudFront, etc.)
      trustProxy: true,
      bodyLimit: 50 * 1024 * 1024,
    }),
    { rawBody: true },
  );

  // Multipart (subida de archivos)
  await app.register(multipart, {
    limits: {
      fileSize: 100 * 1024 * 1024,   // 100 MB
      files: 10,
      headerPairs: 2000,
    },
  });

  // CORS – muy importante diferenciar dev vs prod
  const allowedOrigins = isProduction
    ? [
      'https://ordenes.teamcellmania.com',
      'https://main.d7t3s5bze5863.amplifyapp.com',
      'http://localhost:4200',
      'https://localhost:4200',
      'https://localhost:4300',
      'https://ventas.teamcellmania.com',
      'https://main.d390e7o0gs41o8.amplifyapp.com',
      'https://www.teamcellmania.com',
      'https://teamcellmania.com',
      'https://master.d20yuczo7axzff.amplifyapp.com',
      'https://web.teamcellmania.com',
      'https://main.d32e3wk8og95g5.amplifyapp.com',
      'https://inventario.teamcellmania.com',



    ]
    : ['http://localhost:4200', 'http://localhost:3000'];

  await app.register(fastifyCors, {
    origin: (origin, cb) => {
      // 1. Si no hay origen (Postman desktop, curl, herramientas internas)
      // 2. O si el origen está en nuestra lista blanca
      if (!origin || allowedOrigins.includes(origin)) {
        cb(null, true);
        return;
      }

      // Si estás en desarrollo, podrías ser más permisivo aún
      if (!isProduction) {
        cb(null, true);
        return;
      }

      cb(new Error('Not allowed by CORS s'), false);
    },
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'x-requested-with', 'x-signer-token'],
  });
  // Pipes globales
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,           // ← recomendado: convierte query params y body a tipos
      forbidUnknownValues: true,
    }),
  );

  // Archivos estáticos (si los usas)
  app.getHttpAdapter().getInstance().register(fastifyStatic, {
    root: join(__dirname, '..', 'assets'),
    prefix: '/public/',
    decorateReply: false, // buena práctica con Fastify
  });

  // Interceptor global
  app.useGlobalInterceptors(new RpcToHttpInterceptor());

  // Puerto y host según entorno
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const host = '0.0.0.0';

  await app.listen(port, host);

  const protocol = isProduction ? 'http' : 'http'; // en prod es http interno
  console.log(`🚀 Gateway corriendo en ${protocol}://${host}:${port} (${process.env.NODE_ENV || 'development--'})`);

  if (isProduction) {
    console.log(`   Accesible públicamente → https://ms.teamcellmania.com`);
  }
}

bootstrap().catch((err) => {
  console.error('Error al iniciar el gateway:', err);
  process.exit(1);
});