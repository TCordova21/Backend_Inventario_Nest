import {
    Controller,
    Get,
    Param,
    ParseIntPipe,
    NotFoundException,
    Header,
} from '@nestjs/common';

import { CatalogosService } from './catalogo.service';
import { Public } from '../auth/decorators/public.decorator';
import { getCatalogImageUrl } from './utils/catalog-image.util';

@Controller('compartir')
export class CompartirController {
    constructor(
        private readonly catalogosService: CatalogosService,
    ) { }

    @Get('producto/:id')
    @Public()
    @Header('Content-Type', 'text/html; charset=utf-8')
    async compartirProducto(
        @Param('id', ParseIntPipe) id: number,
    ): Promise<string> {
        const producto = await this.catalogosService.getProducto(id);

        if (!producto) {
            throw new NotFoundException('Producto no encontrado');
        }

        const frontendUrl = process.env.FRONTEND_URL;

        if (!frontendUrl) {
            throw new Error('No se ha configurado FRONTEND_URL');
        }

        const productUrl = `${frontendUrl}/catalogo/${producto.id}`;

        const shareUrl = `${frontendUrl}/compartir/producto/${producto.id}`;

     const imageUrl = getCatalogImageUrl(producto.imagen, {
  width: 1200,
});

        const escapeHtml = (value: string) =>
            value
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');

        const title = escapeHtml(producto.nombre);

        const description = escapeHtml(
            producto.descripcion ||
            `Conoce el diseño ${producto.nombre} en nuestro catálogo.`,
        );

        const safeImageUrl = imageUrl
            ? escapeHtml(imageUrl)
            : '';

        const safeProductUrl = escapeHtml(productUrl);
        const safeShareUrl = escapeHtml(shareUrl);

        return `
      <!DOCTYPE html>
      <html lang="es">
        <head>
          <meta charset="UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />

          <title>${title} | Catálogo</title>

          <meta name="description" content="${description}" />

          <meta property="og:type" content="website" />
          <meta property="og:title" content="${title}" />
          <meta property="og:description" content="${description}" />
          <meta property="og:url" content="${safeShareUrl}" />

          ${safeImageUrl
                ? `<meta property="og:image" content="${safeImageUrl}" />
                 <meta property="og:image:alt" content="${title}" />`
                : ''
            }

          <meta name="twitter:card" content="summary_large_image" />
          <meta name="twitter:title" content="${title}" />
          <meta name="twitter:description" content="${description}" />

          ${safeImageUrl
                ? `<meta name="twitter:image" content="${safeImageUrl}" />`
                : ''
            }

          <meta http-equiv="refresh" content="0;url=${safeProductUrl}" />
        </head>

        <body>
  <script>
    window.location.replace("${safeProductUrl}");
  </script>

  <p>
    Redirigiendo al producto...
    <a href="${safeProductUrl}">Ver diseño</a>
  </p>
</body>
      </html>
    `;
    }
}