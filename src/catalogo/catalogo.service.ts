import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class CatalogosService {
  constructor(private readonly prisma: PrismaService) {}

  // CATÁLOGO COMPLETO
  async getCatalogo() {
    const nodos = await this.prisma.nodos.findMany({
      where: {
        activo: true,
        padre_id: null,
        tipo: 'producto',
      },
      include: {
        other_nodos: {
          where: {
            activo: true,
          },
          include: {
            disenos: {
              where: {
                activo: true,
              },
              include: {
                diseno_color: {
                  include: {
                    colores: true,
                  },
                },
              },
            },
            other_nodos: true,
          },
        },
        disenos: {
          where: {
            activo: true,
          },
          include: {
            diseno_color: {
              include: {
                colores: true,
              },
            },
          },
        },
      },
      orderBy: {
        nombre: 'asc',
      },
    });

    return nodos.map((categoria) => ({
      id: categoria.id,
      nombre: categoria.nombre,
      imagen: categoria.imagen,

      productos: categoria.disenos.map((diseno) =>
        this.formatProducto(diseno, categoria, null),
      ),

      subcategorias: categoria.other_nodos.map((subcategoria) => ({
        id: subcategoria.id,
        nombre: subcategoria.nombre,
        imagen: subcategoria.imagen,

        productos: subcategoria.disenos.map((diseno) =>
          this.formatProducto(diseno, categoria, subcategoria),
        ),
      })),
    }));
  }

  // TODOS LOS PRODUCTOS
  async getProductos() {
    const catalogo = await this.getCatalogo();

    return catalogo.flatMap((categoria) => [
      ...categoria.productos,
      ...categoria.subcategorias.flatMap(
        (subcategoria) => subcategoria.productos,
      ),
    ]);
  }

  // PRODUCTO POR ID
  async getProducto(id: number) {
    const producto = await this.prisma.disenos.findFirst({
      where: {
        id,
        activo: true,
      },
      include: {
        nodos: {
          include: {
            other_nodos: true,
          },
        },
        diseno_color: {
          include: {
            colores: true,
          },
        },
      },
    });

    if (!producto) return null;

    const subcategoria = producto.nodos;

    const categoria = subcategoria?.padre_id
      ? await this.prisma.nodos.findUnique({
          where: {
            id: subcategoria.padre_id,
          },
        })
      : null;

    return this.formatProducto(
      producto,
      categoria,
      categoria ? subcategoria : null,
    );
  }

  // FORMATEAR RESPUESTA PÚBLICA
  private formatProducto(
    diseno: any,
    categoria: any,
    subcategoria: any,
  ) {
    return {
      id: diseno.id,
      nombre: diseno.nombre,
      codigo: diseno.codigo,
      imagen: diseno.imagen,
      descripcion: diseno.descripcion,
      precio: diseno.precio?.toString() ?? null,

      categoria: categoria
        ? {
            id: categoria.id,
            nombre: categoria.nombre,
          }
        : null,

      subcategoria: subcategoria
        ? {
            id: subcategoria.id,
            nombre: subcategoria.nombre,
          }
        : null,

      colores: (diseno.diseno_color ?? []).map((variante: any) => ({
        id: variante.id,
        nombre:
          variante.colores?.nombre ??
          variante.descripcion ??
          'Variante',
        codigo_hex: variante.colores?.codigo_hex ?? null,
      })),
    };
  }
}